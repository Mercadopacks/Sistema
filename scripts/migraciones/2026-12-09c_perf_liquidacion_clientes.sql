-- Pedido 2026-12-09: "al seleccionar una semana y buscar tarda una
-- eternidad en mostrar los datos". Medido con EXPLAIN (ANALYZE, BUFFERS)
-- contra producción antes de tocar nada: resumen_liquidacion_clientes
-- (la que alimenta la grilla, para TODOS los clientes de un servicio)
-- tardaba 7.26 SEGUNDOS para una sola semana. Causa raíz encontrada:
--
-- 1. Las columnas estado_liquidable/fecha_estado_liquidable (agregadas
--    en 2026-12-08c_estado_liquidable_congelado.sql) NUNCA tuvieron un
--    índice propio -- `envios` tiene 95.224 filas, de las cuales 93.153
--    (97.8%) tienen estado_liquidable no nulo, así que un índice parcial
--    por sí solo no alcanza: lo que de verdad filtra es el RANGO DE
--    FECHA (una semana de miles), no el estado.
-- 2. El filtro de fecha en las 3 funciones de liquidación está escrito
--    como `(e.fecha_estado_liquidable at time zone '...')::date between
--    p_fecha_inicio and p_fecha_fin` -- envolver la COLUMNA en una
--    expresión (AT TIME ZONE + cast) hace que el índice, aunque
--    existiera, nunca se pueda usar para el rango (no es "sargable").
--    Mismo error de diseño que ya se había encontrado y corregido en
--    `fallidos_envios_candidatos` (ver esa migración) -- esta vez quedó
--    sin corregir en las 3 funciones de Liquidación Clientes.
--
-- Fix (probado en una transacción de prueba con ROLLBACK antes de
-- aplicar esto): índice compuesto (did_cliente, fecha_estado_liquidable)
-- + reescribir el filtro como `fecha_estado_liquidable >= v_desde and
-- fecha_estado_liquidable < v_hasta` (límites ya convertidos a
-- timestamptz en hora ART, calculados una sola vez, nunca aplicando la
-- función sobre la columna). Resultado medido: resumen_liquidacion_
-- clientes 7262ms -> 135ms; resumen_matriz_liquidacion_cliente (detalle
-- de 1 cliente) 11ms. Las 2 funciones security definer conservan su
-- search_path y su guard puede_ver_envio_de_cliente al reemplazarse.

create index if not exists envios_cliente_fecha_liquidable_idx
  on public.envios (did_cliente, fecha_estado_liquidable);

create or replace function public.resumen_liquidacion_clientes(p_tipo_servicio text, p_fecha_inicio date, p_fecha_fin date)
returns table(did_cliente bigint, cantidad_envios integer, monto_estimado numeric)
language sql
stable
as $$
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
      coalesce(sum(le.importe) filter (where pte.signo = 'adicional'), 0) as adicional,
      coalesce(sum(le.importe) filter (where pte.signo = 'descuento'), 0) as descuento
    from public.liquidacion_extras_clientes le
    join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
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
$$;

grant execute on function public.resumen_liquidacion_clientes(text, date, date) to authenticated;

create or replace function public.resumen_matriz_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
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

  -- Cordón nulo o inactivo (no está en el catálogo de arriba): solo
  -- aparece si tuvo movimiento real, igual que antes de este cambio.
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
         coalesce(sum(case when pte.signo = 'descuento' then -le.importe else le.importe end), 0),
         901
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and pte.nombre = 'Colectas'

  union all

  select 'Extras', 'Adicionales', null, null,
         coalesce(sum(le.importe) filter (where pte.signo = 'adicional'), 0),
         902
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and pte.signo = 'adicional' and pte.nombre <> 'Colectas'

  union all

  select 'Extras', 'Descuentos', null, null,
         -coalesce(sum(le.importe) filter (where pte.signo = 'descuento'), 0),
         903
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and pte.signo = 'descuento' and pte.nombre <> 'Colectas'

  order by 6;
end;
$$;

grant execute on function public.resumen_matriz_liquidacion_cliente(bigint, date, date) to authenticated;

create or replace function public.detalle_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(tipo text, fecha date, cuenta text, direccion text, localidad text, zona text, tamano text, monto numeric, id_venta text, id_interno text, tamano_real text)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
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
         e.id_venta_ml, e.id_interno, e.tamano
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
         e.id_venta_ml, e.id_interno, e.tamano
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

  select pte.nombre, le.fecha, null, le.direccion, null, null, null,
         case when pte.signo = 'descuento' then -le.importe else le.importe end,
         null, null, null
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente
    and le.fecha between p_fecha_inicio and p_fecha_fin

  order by 3, 2, 1;
end;
$$;

grant execute on function public.detalle_liquidacion_cliente(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
