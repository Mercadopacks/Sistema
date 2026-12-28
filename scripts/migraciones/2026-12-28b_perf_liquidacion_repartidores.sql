-- Pedido 2026-12-28: "la grilla al entrar a Liquidación Repartidores
-- tarda mucho en cargar los datos, a veces ni aparecen (solo al
-- recargar la página)". Medido contra producción antes de tocar nada:
-- resumen_liquidacion_repartidores() tardaba ~6.7 SEGUNDOS para una
-- sola semana (177 filas) -- mismo error de diseño ya encontrado y
-- corregido para Liquidación Clientes en
-- 2026-12-09c_perf_liquidacion_clientes.sql, que esta vez quedó sin
-- aplicar a las 4 funciones de Liquidación Repartidores: el filtro de
-- fecha está escrito como `e.fecha_mercadopacks::date between
-- p_fecha_inicio and p_fecha_fin` -- envolver la COLUMNA en un cast
-- hace que el índice (aunque exista, `envios_fecha_mercadopacks_idx`)
-- no sea sargable para un rango: Postgres termina recorriendo TODO el
-- índice/tabla en vez de saltar directo al rango pedido (confirmado
-- con EXPLAIN ANALYZE: "Rows Removed by Filter" en decenas de miles).
-- Esto, sumado al resto de la carga de la pantalla (Promise.all con el
-- roster completo + liquidaciones del período), probablemente dispara
-- el timeout de PostgREST bajo carga real -- explicando por qué
-- "a veces ni aparecen" (el RPC nunca responde, `errResumen` queda en
-- true y la pantalla se queda en "Cargando…" para siempre) y por qué
-- recargar la página "arregla" la situación (reintento con la base
-- momentáneamente menos ocupada, no un fix real).
--
-- Fix (mismo patrón probado en clientes): rango con límites ya
-- convertidos a timestamptz calculados una sola vez, nunca aplicando
-- una función sobre la columna -- y un índice compuesto
-- (chofer_lightdata_id, fecha_mercadopacks) para las 3 funciones que
-- filtran por chofer puntual (calcular_totales/detalle/resumen_matriz).
-- `fecha_mercadopacks` ya es timestamptz (a diferencia de
-- fecha_estado_liquidable en Clientes, no hace falta "at time zone"
-- para convertir un date a instante -- alcanza con el cast directo a
-- timestamptz, que toma la medianoche en la zona horaria de la sesión;
-- mismo comportamiento ya usado en el resto del motor de Repartidores,
-- no se cambia el significado de "qué día es un envío").

create index if not exists envios_chofer_lightdata_fecha_mercadopacks_idx
  on public.envios (chofer_lightdata_id, fecha_mercadopacks);

create or replace function public.resumen_liquidacion_repartidores(p_fecha_inicio date, p_fecha_fin date)
returns table(
  chofer_id bigint,
  repartidor text,
  cantidad_envios bigint,
  monto_envios numeric,
  cantidad_colectas bigint,
  monto_colectas numeric,
  cantidad_adicional bigint,
  monto_adicional numeric,
  cantidad_descuento bigint,
  monto_descuento numeric,
  monto_total numeric
)
language sql
stable
as $$
  with bounds as (
    select p_fecha_inicio::timestamptz as v_desde, (p_fecha_fin + 1)::timestamptz as v_hasta
  ),
  envios_agg as (
    select cr.id as chofer_id, count(*) as cantidad, coalesce(sum(pre.precio), 0) as monto
    from public.envios e
    cross join bounds b
    join public.choferes_roster cr on cr.lightdata_id = e.chofer_lightdata_id
    join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
    join public.precios_repartidor pr on pr.chofer_id = cr.id and pr.activo
    join public.precios_repartidor_envio pre
      on pre.precios_repartidor_id = pr.id
     and pre.tamano_paquete_id = tp.id
     and pre.cordon_id = e.cordon_id
    where e.fecha_mercadopacks >= b.v_desde and e.fecha_mercadopacks < b.v_hasta
    group by cr.id
  ),
  colectas_agg as (
    select cd.chofer_id, count(*) as cantidad, coalesce(sum(cd.monto), 0) as monto
    from public.colectas_diarias cd
    where cd.llego = true and cd.fecha between p_fecha_inicio and p_fecha_fin
    group by cd.chofer_id
  ),
  extras_agg as (
    select le.chofer_id,
           count(*) filter (where coalesce(le.signo, pte.signo) = 'adicional') as cant_adic,
           coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'adicional'), 0) as monto_adic,
           count(*) filter (where coalesce(le.signo, pte.signo) = 'descuento') as cant_desc,
           coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'descuento'), 0) as monto_desc
    from public.liquidacion_extras_repartidores le
    left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
    where le.fecha between p_fecha_inicio and p_fecha_fin
    group by le.chofer_id
  ),
  choferes_relevantes as (
    select chofer_id from envios_agg
    union select chofer_id from colectas_agg
    union select chofer_id from extras_agg
  )
  select
    cr.id,
    cr.nombre,
    coalesce(ea.cantidad, 0), coalesce(ea.monto, 0),
    coalesce(ca.cantidad, 0), coalesce(ca.monto, 0),
    coalesce(xa.cant_adic, 0), coalesce(xa.monto_adic, 0),
    coalesce(xa.cant_desc, 0), coalesce(xa.monto_desc, 0),
    coalesce(ea.monto, 0) + coalesce(ca.monto, 0) + coalesce(xa.monto_adic, 0) - coalesce(xa.monto_desc, 0)
  from choferes_relevantes cr0
  join public.choferes_roster cr on cr.id = cr0.chofer_id
  left join envios_agg ea on ea.chofer_id = cr.id
  left join colectas_agg ca on ca.chofer_id = cr.id
  left join extras_agg xa on xa.chofer_id = cr.id;
$$;

grant execute on function public.resumen_liquidacion_repartidores(date, date) to authenticated;

create or replace function public.calcular_totales_liquidacion_repartidor(p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date)
returns jsonb
language plpgsql
stable
as $$
declare
  v_precios_id bigint;
  v_lightdata_id integer;
  v_desde timestamptz;
  v_hasta timestamptz;
  v_total_envios numeric := 0;
  v_cantidad_envios integer := 0;
  v_total_colectas numeric := 0;
  v_cantidad_colectas integer := 0;
  v_total_adicional numeric := 0;
  v_cantidad_adicional integer := 0;
  v_total_descuento numeric := 0;
  v_cantidad_descuento integer := 0;
begin
  v_desde := p_fecha_inicio::timestamptz;
  v_hasta := (p_fecha_fin + 1)::timestamptz;

  select lightdata_id into v_lightdata_id from public.choferes_roster where id = p_chofer_id;
  select id into v_precios_id from public.precios_repartidor where chofer_id = p_chofer_id and activo limit 1;

  select coalesce(sum(pre.precio), 0), count(*)
    into v_total_envios, v_cantidad_envios
  from public.envios e
  join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id
   and pre.tamano_paquete_id = tp.id
   and pre.cordon_id = e.cordon_id
  where v_lightdata_id is not null
    and e.chofer_lightdata_id = v_lightdata_id
    and e.fecha_mercadopacks >= v_desde and e.fecha_mercadopacks < v_hasta;

  select coalesce(sum(cd.monto), 0), count(*)
    into v_total_colectas, v_cantidad_colectas
  from public.colectas_diarias cd
  where cd.chofer_id = p_chofer_id
    and cd.llego = true
    and cd.fecha between p_fecha_inicio and p_fecha_fin;

  select
    coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'adicional'), 0),
    count(*) filter (where coalesce(le.signo, pte.signo) = 'adicional'),
    coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'descuento'), 0),
    count(*) filter (where coalesce(le.signo, pte.signo) = 'descuento')
    into v_total_adicional, v_cantidad_adicional, v_total_descuento, v_cantidad_descuento
  from public.liquidacion_extras_repartidores le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.chofer_id = p_chofer_id
    and le.fecha between p_fecha_inicio and p_fecha_fin;

  return jsonb_build_object(
    'total_envios', v_total_envios,
    'cantidad_envios', v_cantidad_envios,
    'total_colectas', v_total_colectas,
    'cantidad_colectas', v_cantidad_colectas,
    'total_adicional', v_total_adicional,
    'cantidad_adicional', v_cantidad_adicional,
    'total_descuento', v_total_descuento,
    'cantidad_descuento', v_cantidad_descuento,
    'monto_a_pagar', v_total_envios + v_total_colectas + v_total_adicional - v_total_descuento
  );
end;
$$;

create or replace function public.detalle_liquidacion_repartidor(p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(tipo text, fecha date, direccion text, localidad text, zona text, tamano text, monto numeric, id_interno text)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_precios_id bigint;
  v_lightdata_id integer;
  v_desde timestamptz;
  v_hasta timestamptz;
begin
  v_desde := p_fecha_inicio::timestamptz;
  v_hasta := (p_fecha_fin + 1)::timestamptz;

  select lightdata_id into v_lightdata_id from public.choferes_roster where id = p_chofer_id;
  select id into v_precios_id from public.precios_repartidor where chofer_id = p_chofer_id and activo limit 1;

  return query
  select 'Envío'::text,
         e.fecha_mercadopacks::date,
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'), e.tamano,
         coalesce(pre.precio, 0),
         e.id_interno
  from public.envios e
  left join public.envios_contacto_destinatario ecd on ecd.id_interno = e.id_interno
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id and pre.tamano_paquete_id = tp.id and pre.cordon_id = e.cordon_id
  where v_lightdata_id is not null
    and e.chofer_lightdata_id = v_lightdata_id
    and e.fecha_mercadopacks >= v_desde and e.fecha_mercadopacks < v_hasta

  union all

  select 'Colecta', cd.fecha,
         nullif(trim(both ' - ' from coalesce(lc.nombre_fantasia || ' - ', '') || coalesce(cd.direccion, '')), ''),
         cs.localidad,
         null, null, cd.monto, null
  from public.colectas_diarias cd
  left join public.lightdata_clientes lc on lc.did = cd.did_cliente
  left join public.clientes_sucursales cs on cs.did_cliente = cd.did_cliente and cs.direccion = cd.direccion
  where cd.chofer_id = p_chofer_id and cd.llego = true and cd.fecha between p_fecha_inicio and p_fecha_fin

  union all

  select case when coalesce(le.signo, pte.signo) = 'descuento' then 'Descuento' else 'Adicional' end,
         le.fecha, coalesce(pte.nombre, le.observaciones, initcap(le.signo)), null, null, null,
         case when coalesce(le.signo, pte.signo) = 'descuento' then -le.importe else le.importe end,
         null
  from public.liquidacion_extras_repartidores le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.chofer_id = p_chofer_id and le.fecha between p_fecha_inicio and p_fecha_fin

  order by 2, 1;
end;
$$;

create or replace function public.resumen_matriz_liquidacion_repartidor(p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_precios_id bigint;
  v_lightdata_id integer;
  v_desde timestamptz;
  v_hasta timestamptz;
begin
  v_desde := p_fecha_inicio::timestamptz;
  v_hasta := (p_fecha_fin + 1)::timestamptz;

  select lightdata_id into v_lightdata_id from public.choferes_roster where id = p_chofer_id;
  select id into v_precios_id from public.precios_repartidor where chofer_id = p_chofer_id and activo limit 1;

  return query
  with combos as (
    select co.id as cordon_id, co.nombre as cordon_nombre, co.orden as cordon_orden,
           tp.id as tamano_id, tp.nombre as tamano_nombre, tp.orden as tamano_orden
    from public.parametros_cordones co
    cross join public.parametros_tamanos_paquete tp
    where co.activo
  ),
  envios_agg as (
    select e.cordon_id, e.tamano, count(*) as cantidad
    from public.envios e
    where v_lightdata_id is not null
      and e.chofer_lightdata_id = v_lightdata_id
      and e.fecha_mercadopacks >= v_desde and e.fecha_mercadopacks < v_hasta
      and e.cordon_id in (select id from public.parametros_cordones where activo)
    group by e.cordon_id, e.tamano
  )
  select combos.cordon_nombre, combos.tamano_nombre,
         coalesce(ea.cantidad, 0)::numeric,
         pre.precio,
         coalesce(ea.cantidad, 0) * coalesce(pre.precio, 0),
         combos.cordon_orden * 10 + combos.tamano_orden
  from combos
  left join envios_agg ea on ea.cordon_id = combos.cordon_id and ea.tamano = combos.tamano_nombre
  left join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id and pre.tamano_paquete_id = combos.tamano_id and pre.cordon_id = combos.cordon_id

  union all

  select coalesce(co.nombre, 'Sin cordón asignar'), e.tamano,
         count(*)::numeric, max(pre.precio), sum(coalesce(pre.precio, 0)),
         coalesce(co.orden, 99) * 10 + coalesce(tp.orden, 99)
  from public.envios e
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id and pre.tamano_paquete_id = tp.id and pre.cordon_id = e.cordon_id
  where v_lightdata_id is not null
    and e.chofer_lightdata_id = v_lightdata_id
    and e.fecha_mercadopacks >= v_desde and e.fecha_mercadopacks < v_hasta
    and (e.cordon_id is null or e.cordon_id not in (select id from public.parametros_cordones where activo))
  group by coalesce(co.nombre, 'Sin cordón asignar'), coalesce(co.orden, 99), e.tamano, coalesce(tp.orden, 99)

  union all

  select 'Extras', 'Colectas', count(*)::numeric, null, coalesce(sum(cd.monto), 0), 901
  from public.colectas_diarias cd
  where cd.chofer_id = p_chofer_id and cd.llego = true and cd.fecha between p_fecha_inicio and p_fecha_fin

  union all

  select 'Extras', 'Adicionales', null, null, coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'adicional'), 0), 902
  from public.liquidacion_extras_repartidores le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.chofer_id = p_chofer_id and le.fecha between p_fecha_inicio and p_fecha_fin

  union all

  select 'Extras', 'Descuentos', null, null, -coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'descuento'), 0), 903
  from public.liquidacion_extras_repartidores le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.chofer_id = p_chofer_id and le.fecha between p_fecha_inicio and p_fecha_fin;
end;
$$;

grant execute on function public.calcular_totales_liquidacion_repartidor(bigint, date, date) to authenticated;
grant execute on function public.detalle_liquidacion_repartidor(bigint, date, date) to authenticated;
grant execute on function public.resumen_matriz_liquidacion_repartidor(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
