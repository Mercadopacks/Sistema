-- Pedido 2026-12-28 (seguimiento de Andrés Rodríguez: "deberían ser 93 y me
-- figuran 92"): el motor de Liquidación Repartidores agrupaba los envíos por
-- `envios.fecha_mercadopacks` -- un campo CRUDO que Lightdata nunca corrige
-- cuando un envío necesita una 2da visita (queda pegado a la fecha del
-- PRIMER intento). El envío id_interno 1363460 de Andrés tiene
-- fecha_mercadopacks = 20/12 (semana anterior) pero se entregó de verdad el
-- 22/12 (semana actual) tras una "2da visita" -- Lightdata lo cuenta en la
-- semana 21-27/12 (su propio filtro "Fecha entregado"), nosotros lo
-- contábamos en la semana 14-20/12, así que desaparecía de la semana que el
-- repartidor esperaba ver.
--
-- Liquidación Clientes ya resuelve esto bien: usa `fecha_estado_liquidable`
-- (un campo que SÍ se recalcula cuando el estado cambia -- ver
-- reconciliar_estado_fecha_estado.py / backfill_fecha_estado_viejos.py,
-- construidos precisamente para mantenerlo al día) en vez de
-- fecha_mercadopacks. El motor de Repartidores se armó copiando la
-- estructura de Clientes pero se usó la columna equivocada.
--
-- Medido en producción (semana 21-27/12/2026 sola): 3.131 envíos y 224
-- repartidores con fecha_mercadopacks distinta de fecha_estado_liquidable
-- -- la gran mayoría (2.672) un solo día de diferencia, pero hasta 6 días en
-- algunos casos. No es un caso aislado de Andrés.
--
-- De paso, el motor de Repartidores tampoco filtraba por
-- `estado_liquidable is not null` (a diferencia de Clientes) -- así que
-- contaba CUALQUIER envío asignado al chofer en la ventana de fecha, incluido
-- "Cancelado", "Devuelto al cliente", "En camino al destinatario" (todavía
-- sin entregar), etc. Se agrega el mismo filtro que ya usa Clientes.

create index if not exists envios_chofer_lightdata_fecha_estado_liquidable_idx
  on public.envios (chofer_lightdata_id, fecha_estado_liquidable);

create or replace function public.resumen_liquidacion_repartidores(p_fecha_inicio date, p_fecha_fin date)
 returns table(chofer_id bigint, repartidor text, cantidad_envios bigint, monto_envios numeric, cantidad_colectas bigint, monto_colectas numeric, cantidad_adicional bigint, monto_adicional numeric, cantidad_descuento bigint, monto_descuento numeric, monto_total numeric)
 language sql
 stable
as $function$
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
    where e.estado_liquidable is not null
      and e.fecha_estado_liquidable >= b.v_desde and e.fecha_estado_liquidable < b.v_hasta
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
$function$;

create or replace function public.calcular_totales_liquidacion_repartidor(p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date)
 returns jsonb
 language plpgsql
 stable
as $function$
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
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta;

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
$function$;

create or replace function public.resumen_matriz_liquidacion_repartidor(p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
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
      and e.estado_liquidable is not null
      and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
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
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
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
$function$;

create or replace function public.detalle_liquidacion_repartidor(p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(tipo text, fecha date, direccion text, localidad text, zona text, tamano text, monto numeric, id_interno text)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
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
         e.fecha_estado_liquidable::date,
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
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta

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
$function$;

grant execute on function public.resumen_liquidacion_repartidores(date, date) to authenticated;
grant execute on function public.calcular_totales_liquidacion_repartidor(bigint, date, date) to authenticated;
grant execute on function public.resumen_matriz_liquidacion_repartidor(bigint, date, date) to authenticated;
grant execute on function public.detalle_liquidacion_repartidor(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
