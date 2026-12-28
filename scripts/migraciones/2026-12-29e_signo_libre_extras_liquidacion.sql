-- Pedido 2026-12-28: en el modal de "Agregar extra/descuento" (Adicionales,
-- Liquidación Clientes/Repartidores), "Concepto" (tipo_extra_id, catálogo
-- parametros_tipos_extra filtrado por Signo) es hoy OBLIGATORIO para
-- guardar -- pero el catálogo está lejos de cubrir todas las combinaciones
-- de Signo x Aplica a (ej. hoy no existe NINGÚN concepto con
-- signo='adicional' y aplica_a en 'repartidor'/'ambos' -- un Adicional para
-- un repartidor es HOY IMPOSIBLE de cargar). "Dijimos que eso iba a estar
-- libre, solo colocar el tipo, importe y observaciones" -- Concepto pasa a
-- ser OPCIONAL: se agrega una columna `signo` propia (no depende más de
-- elegir un concepto del catálogo para saber si suma o resta), y
-- `tipo_extra_id` pasa a ser nullable. Cuando no se elige concepto, el
-- detalle de la liquidación (columna reusada "Dirección/Detalle", ver
-- detalle_liquidacion_cliente/detalle_liquidacion_repartidor) muestra la
-- observación cargada a mano en su lugar.

alter table public.liquidacion_extras_clientes add column if not exists signo text;
alter table public.liquidacion_extras_repartidores add column if not exists signo text;

update public.liquidacion_extras_clientes le
  set signo = pte.signo
  from public.parametros_tipos_extra pte
  where pte.id = le.tipo_extra_id and le.signo is null;

update public.liquidacion_extras_repartidores le
  set signo = pte.signo
  from public.parametros_tipos_extra pte
  where pte.id = le.tipo_extra_id and le.signo is null;

alter table public.liquidacion_extras_clientes alter column signo set not null;
alter table public.liquidacion_extras_repartidores alter column signo set not null;

alter table public.liquidacion_extras_clientes
  add constraint liquidacion_extras_clientes_signo_check check (signo in ('adicional','descuento'));
alter table public.liquidacion_extras_repartidores
  add constraint liquidacion_extras_repartidores_signo_check check (signo in ('adicional','descuento'));

alter table public.liquidacion_extras_clientes alter column tipo_extra_id drop not null;
alter table public.liquidacion_extras_repartidores alter column tipo_extra_id drop not null;

-- ===================== RPCs: tipo_extra_id pasa a LEFT JOIN, el signo se
-- lee de `le.signo` (ya no hace falta el catálogo para saber si suma/resta) =====================

create or replace function public.calcular_totales_liquidacion_repartidor(p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date)
 returns jsonb
 language plpgsql
 stable
as $function$
declare
  v_precios_id bigint;
  v_total_envios numeric := 0;
  v_cantidad_envios integer := 0;
  v_total_colectas numeric := 0;
  v_cantidad_colectas integer := 0;
  v_total_adicional numeric := 0;
  v_cantidad_adicional integer := 0;
  v_total_descuento numeric := 0;
  v_cantidad_descuento integer := 0;
begin
  select id into v_precios_id from public.precios_repartidor where chofer_id = p_chofer_id and activo limit 1;

  select coalesce(sum(pre.precio), 0), count(*)
    into v_total_envios, v_cantidad_envios
  from public.envios e
  join public.choferes_roster cr on cr.lightdata_id = e.chofer_lightdata_id
  join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id
   and pre.tamano_paquete_id = tp.id
   and pre.cordon_id = e.cordon_id
  where cr.id = p_chofer_id
    and e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin;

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

create or replace function public.resumen_liquidacion_clientes(p_tipo_servicio text, p_fecha_inicio date, p_fecha_fin date)
 returns table(did_cliente bigint, cantidad_envios integer, monto_estimado numeric)
 language sql
 stable
as $function$
  with bounds as (
    select (p_fecha_inicio::timestamp at time zone 'America/Argentina/Buenos_Aires') as v_desde,
           ((p_fecha_fin + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires') as v_hasta
  ),
  precios as (
    select * from public.precios_cliente where tipo_servicio = p_tipo_servicio and activo and vigente_hasta is null
  ),
  envios_normales as (
    select e.did_cliente, count(*) as cantidad, coalesce(sum(pce.precio), 0) as total
    from public.envios e
    cross join bounds b
    join precios pc on pc.did_cliente = e.did_cliente
    join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
    left join public.precios_cliente_envio pce
      on pce.precios_cliente_id = pc.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
    where e.estado_liquidable is not null
      and e.fecha_estado_liquidable >= b.v_desde and e.fecha_estado_liquidable < b.v_hasta
      and coalesce(e.origen, '') <> 'ML TURBO'
    group by e.did_cliente
  ),
  turbo as (
    select e.did_cliente, count(*) as cantidad
    from public.envios e
    cross join bounds b
    join precios pc on pc.did_cliente = e.did_cliente
    where e.estado_liquidable is not null
      and e.fecha_estado_liquidable >= b.v_desde and e.fecha_estado_liquidable < b.v_hasta
      and e.origen = 'ML TURBO'
    group by e.did_cliente
  ),
  extras as (
    select le.did_cliente,
      coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'adicional'), 0) as adicional,
      coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'descuento'), 0) as descuento
    from public.liquidacion_extras_clientes le
    left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
    where le.fecha between p_fecha_inicio and p_fecha_fin
    group by le.did_cliente
  )
  select
    pc.did_cliente,
    (coalesce(en.cantidad, 0) + coalesce(tb.cantidad, 0))::int as cantidad_envios,
    coalesce(en.total, 0)
      + coalesce(tb.cantidad, 0) * coalesce(pc.precio_turbo_envio, 0)
      + coalesce(ex.adicional, 0) - coalesce(ex.descuento, 0)
      + case when pc.tipo_servicio = 'fulfillment'
             then (coalesce(en.cantidad, 0) + coalesce(tb.cantidad, 0)) * coalesce(pc.precio_despacho_envio, 0)
             else 0 end
      as monto_estimado
  from precios pc
  left join envios_normales en on en.did_cliente = pc.did_cliente
  left join turbo tb on tb.did_cliente = pc.did_cliente
  left join extras ex on ex.did_cliente = pc.did_cliente;
$function$;

create or replace function public.resumen_liquidacion_repartidores(p_fecha_inicio date, p_fecha_fin date)
 returns table(chofer_id bigint, repartidor text, cantidad_envios bigint, monto_envios numeric, cantidad_colectas bigint, monto_colectas numeric, cantidad_adicional bigint, monto_adicional numeric, cantidad_descuento bigint, monto_descuento numeric, monto_total numeric)
 language sql
 stable
as $function$
  with envios_agg as (
    select cr.id as chofer_id, count(*) as cantidad, coalesce(sum(pre.precio), 0) as monto
    from public.envios e
    join public.choferes_roster cr on cr.lightdata_id = e.chofer_lightdata_id
    join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
    join public.precios_repartidor pr on pr.chofer_id = cr.id and pr.activo
    join public.precios_repartidor_envio pre
      on pre.precios_repartidor_id = pr.id
     and pre.tamano_paquete_id = tp.id
     and pre.cordon_id = e.cordon_id
    where e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin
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

create or replace function public.resumen_matriz_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_precios record;
  v_desde timestamptz;
  v_hasta timestamptz;
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  v_desde := p_fecha_inicio::timestamp at time zone 'America/Argentina/Buenos_Aires';
  v_hasta := (p_fecha_fin + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires';

  select * into v_precios from public.precios_cliente
  where did_cliente = p_did_cliente and activo and vigente_hasta is null limit 1;

  return query
  with combos as (
    select co.id as cordon_id, co.nombre as cordon_nombre, co.orden as cordon_orden,
           cat.categoria, cat.orden_cat, cat.tamano_id
    from public.parametros_cordones co
    cross join (
      select 'Pequeños' as categoria, 1 as orden_cat, (select id from public.parametros_tamanos_paquete where nombre = 'Pequeño') as tamano_id
      union all
      select 'Grandes', 2, (select id from public.parametros_tamanos_paquete where nombre = 'Grande')
    ) cat
    where co.activo
  ),
  envios_agg as (
    select e.cordon_id,
           case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end as categoria,
           count(*) as cantidad
    from public.envios e
    where e.did_cliente = p_did_cliente
      and e.estado_liquidable is not null
      and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
      and coalesce(e.origen, '') <> 'ML TURBO'
      and e.cordon_id in (select id from public.parametros_cordones where activo)
    group by e.cordon_id, (case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end)
  )
  select combos.cordon_nombre,
         combos.categoria,
         coalesce(ea.cantidad, 0)::numeric,
         pce.precio,
         coalesce(ea.cantidad, 0) * coalesce(pce.precio, 0),
         combos.cordon_orden * 10 + combos.orden_cat
  from combos
  left join envios_agg ea on ea.cordon_id = combos.cordon_id and ea.categoria = combos.categoria
  left join public.precios_cliente_envio pce
    on pce.precios_cliente_id = v_precios.id and pce.tamano_paquete_id = combos.tamano_id and pce.cordon_id = combos.cordon_id

  union all

  select coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         count(*)::numeric,
         max(pce.precio),
         sum(coalesce(pce.precio, 0)),
         coalesce(co.orden, 99) * 10 + (case when e.tamano = 'Pequeño' then 1 else 2 end)
  from public.envios e
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_cliente_envio pce
    on pce.precios_cliente_id = v_precios.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
  where e.did_cliente = p_did_cliente
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
    and coalesce(e.origen, '') <> 'ML TURBO'
    and (e.cordon_id is null or e.cordon_id not in (select id from public.parametros_cordones where activo))
  group by coalesce(co.nombre, 'Sin cordón asignar'), coalesce(co.orden, 99),
           (case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end),
           (case when e.tamano = 'Pequeño' then 1 else 2 end)

  union all

  select 'Extras', 'Turbos',
         cnt.cantidad::numeric, v_precios.precio_turbo_envio, cnt.cantidad * coalesce(v_precios.precio_turbo_envio, 0),
         900
  from (
    select count(*) as cantidad from public.envios e
    where e.did_cliente = p_did_cliente
      and e.estado_liquidable is not null
      and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
      and e.origen = 'ML TURBO'
  ) cnt

  union all

  select 'Extras', 'Colectas',
         count(*)::numeric, null,
         coalesce(sum(case when coalesce(le.signo, pte.signo) = 'descuento' then -le.importe else le.importe end), 0),
         901
  from public.liquidacion_extras_clientes le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and pte.nombre = 'Colectas'

  union all

  select 'Extras', 'Adicionales', null, null,
         coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'adicional'), 0),
         902
  from public.liquidacion_extras_clientes le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and coalesce(le.signo, pte.signo) = 'adicional' and coalesce(pte.nombre, '') <> 'Colectas'

  union all

  select 'Extras', 'Descuentos', null, null,
         -coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'descuento'), 0),
         903
  from public.liquidacion_extras_clientes le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and coalesce(le.signo, pte.signo) = 'descuento' and coalesce(pte.nombre, '') <> 'Colectas'

  order by 6;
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
begin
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
      and e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin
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
    and e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin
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

create or replace function public.extras_por_dia_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(fecha date, importe numeric, nombre text, signo text)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  return query
  select le.fecha, le.importe, coalesce(pte.nombre, le.observaciones, initcap(le.signo)), coalesce(le.signo, pte.signo)
  from public.liquidacion_extras_clientes le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente
    and le.fecha >= p_fecha_inicio and le.fecha <= p_fecha_fin;
end;
$function$;

create or replace function public.detalle_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(tipo text, fecha date, cuenta text, direccion text, localidad text, zona text, tamano text, monto numeric, id_venta text, id_interno text, tamano_real text, detalle text)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_desde timestamptz;
  v_hasta timestamptz;
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  v_desde := p_fecha_inicio::timestamp at time zone 'America/Argentina/Buenos_Aires';
  v_hasta := (p_fecha_fin + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires';

  return query
  select 'Envío'::text,
         (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pce.precio,
         e.id_venta_ml, e.id_interno, e.tamano,
         null::text
  from public.envios e
  join public.precios_cliente pc on pc.did_cliente = e.did_cliente and pc.activo and pc.vigente_hasta is null
  join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_cliente_envio pce
    on pce.precios_cliente_id = pc.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
  left join public.envios_contacto_destinatario ecd on ecd.id_interno = e.id_interno
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join lateral (
    select lc2.ml_user
    from public.lightdata_cuentas lc2
    where lc2.ml_id_vendedor = e.usuario_ml_id
    order by lc2.actualizado_en desc nulls last, lc2.did desc
    limit 1
  ) lc on true
  where e.did_cliente = p_did_cliente
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
    and coalesce(e.origen, '') <> 'ML TURBO'

  union all

  select 'Turbo',
         (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pc.precio_turbo_envio,
         e.id_venta_ml, e.id_interno, e.tamano,
         null::text
  from public.envios e
  join public.precios_cliente pc on pc.did_cliente = e.did_cliente and pc.activo and pc.vigente_hasta is null
  left join public.envios_contacto_destinatario ecd on ecd.id_interno = e.id_interno
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join lateral (
    select lc2.ml_user
    from public.lightdata_cuentas lc2
    where lc2.ml_id_vendedor = e.usuario_ml_id
    order by lc2.actualizado_en desc nulls last, lc2.did desc
    limit 1
  ) lc on true
  where e.did_cliente = p_did_cliente
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
    and e.origen = 'ML TURBO'

  union all

  select case when coalesce(le.signo, pte.signo) = 'descuento' then 'Descuento' else 'Adicional' end,
         le.fecha, null, le.direccion, null, null, null,
         case when coalesce(le.signo, pte.signo) = 'descuento' then -le.importe else le.importe end,
         null, null, null,
         coalesce(pte.nombre, le.observaciones, initcap(le.signo))
  from public.liquidacion_extras_clientes le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente
    and le.fecha between p_fecha_inicio and p_fecha_fin

  order by 3, 2, 1;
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
begin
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
    and e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin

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

notify pgrst, 'reload schema';
