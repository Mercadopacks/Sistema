-- Pedido 2026-12-08: un envío que se entrega de verdad y DESPUÉS pasa a
-- "Devuelto al cliente" (flujo de cambios: se entrega, el cliente pide
-- cambiar el producto, se genera un segundo envío para la entrega del
-- cambio, y el original vuelve a depósito -- Maria Jose, del sector,
-- actualiza el estado a "Devuelto al cliente" en Lightdata) SIGUE siendo
-- una entrega efectiva y debe facturarse igual -- confirmado con el
-- usuario. Hasta ahora, Liquidación Clientes filtraba por el `estado`
-- ACTUAL del envío, así que esa entrega desaparecía de la facturación en
-- cuanto Lightdata actualizaba el estado a "Devuelto al cliente" (o
-- cualquier otro estado posterior) -- confirmado en producción: 34 casos
-- reales encontrados al comparar contra un export fresco de Lightdata.
--
-- QUÉ MODIFICA:
-- 1. Dos columnas nuevas en `envios` (aditivas, no rompen nada existente):
--    `estado_liquidable` / `fecha_estado_liquidable` -- se completan UNA
--    SOLA VEZ, la primera vez que el envío llega a un estado liquidable
--    (Entregado / Entregado 2DA visita), y nunca se vuelven a tocar
--    después aunque `estado` siga cambiando -- a diferencia de `estado`/
--    `fecha_estado`, que siguen reflejando la verdad operativa actual
--    (útil para logística: saber que el producto volvió a depósito).
-- 2. Un trigger BEFORE INSERT OR UPDATE en `envios` que las completa
--    automáticamente -- cubre los 4 scripts de sync (vincular_choferes_
--    envios.py, publicar_supabase.py, los 2 backfills) de una sola vez,
--    sin tocar ninguno de ellos: el trigger corre sin importar qué
--    proceso haga el UPDATE/INSERT.
-- 3. Backfill de los envíos que HOY están en estado liquidable (la
--    inmensa mayoría) -- copia estado/fecha_estado tal cual.
-- 4. Backfill puntual de 20 envíos ya identificados (de los 09/11 al
--    06/12/2026) que se entregaron y después revirtieron ANTES de hoy,
--    así que su `fecha_estado` ya quedó pisada por la reversión -- se
--    buscó a mano, vía el historial real de Lightdata, la fecha de la
--    última vez que estuvieron en un estado liquidable. (Se descartaron
--    5 envíos más que la comparación había marcado "Entregado" en nuestra
--    base pero que el historial de Lightdata nunca muestra como
--    entregados -- no corresponde marcarlos liquidables sin evidencia.)
-- 5. Las 3 funciones de liquidación (`resumen_liquidacion_clientes`,
--    `resumen_matriz_liquidacion_cliente`, `detalle_liquidacion_cliente`)
--    pasan a filtrar/agrupar por `estado_liquidable`/`fecha_estado_
--    liquidable` en vez de `estado`/`fecha_estado`.
--
-- NO afecta ninguna liquidación ya generada: esas leen de las tablas
-- congeladas `liquidacion_cliente_detalle`/`_detalle_envio`, que esta
-- migración no toca -- solo cambia el cálculo EN VIVO (pendiente/
-- borrador, y liquidaciones nuevas que se generen de ahora en adelante).
--
-- CÓMO REVERTIR: `drop trigger trg_set_estado_liquidable on envios; drop
-- function fn_set_estado_liquidable(); alter table envios drop column
-- estado_liquidable, drop column fecha_estado_liquidable;` + volver a
-- aplicar la versión anterior de las 3 funciones (ver
-- 2026-12-08_fix_timezone_ar_liquidacion_y_grant_historico.sql para esa
-- definición previa).

alter table public.envios
  add column if not exists estado_liquidable text,
  add column if not exists fecha_estado_liquidable timestamptz;

create or replace function public.fn_set_estado_liquidable()
returns trigger
language plpgsql
as $$
begin
  if NEW.estado_liquidable is null
     and upper(NEW.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA') then
    NEW.estado_liquidable := NEW.estado;
    NEW.fecha_estado_liquidable := NEW.fecha_estado;
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_set_estado_liquidable on public.envios;
create trigger trg_set_estado_liquidable
before insert or update on public.envios
for each row execute function public.fn_set_estado_liquidable();

-- Backfill 1: lo que hoy ya esta en estado liquidable.
update public.envios
set estado_liquidable = estado, fecha_estado_liquidable = fecha_estado
where estado_liquidable is null
  and upper(estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA');

-- Backfill 2: los 20 casos puntuales que se entregaron y revirtieron
-- antes de hoy, con la fecha real de entrega encontrada a mano en el
-- historial de Lightdata.
update public.envios as e set
  estado_liquidable = v.estado_liquidable,
  fecha_estado_liquidable = v.fecha_estado_liquidable
from (values
  ('1247354', 'Entregado', '2026-11-20T18:43:00-03:00'::timestamptz),
  ('1245141', 'Entregado', '2026-11-19T19:54:00-03:00'::timestamptz),
  ('1231004', 'Entregado', '2026-11-14T17:14:00-03:00'::timestamptz),
  ('1230773', 'Entregado', '2026-11-14T16:18:00-03:00'::timestamptz),
  ('1230714', 'Entregado', '2026-11-14T20:35:00-03:00'::timestamptz),
  ('1230668', 'Entregado', '2026-11-14T22:49:00-03:00'::timestamptz),
  ('1229595', 'Entregado', '2026-11-16T21:45:00-03:00'::timestamptz),
  ('1228720', 'Entregado', '2026-11-13T22:49:00-03:00'::timestamptz),
  ('1228484', 'Entregado', '2026-11-13T19:10:00-03:00'::timestamptz),
  ('1226698', 'Entregado', '2026-11-14T14:35:00-03:00'::timestamptz),
  ('1226504', 'Entregado', '2026-11-14T19:02:00-03:00'::timestamptz),
  ('1225589', 'Entregado', '2026-11-12T20:07:00-03:00'::timestamptz),
  ('1224760', 'Entregado', '2026-11-12T18:12:00-03:00'::timestamptz),
  ('1224122', 'Entregado', '2026-11-14T10:53:00-03:00'::timestamptz),
  ('1223240', 'Entregado', '2026-11-14T19:47:00-03:00'::timestamptz),
  ('1221255', 'Entregado', '2026-11-13T21:30:00-03:00'::timestamptz),
  ('1221208', 'Entregado', '2026-11-13T19:43:00-03:00'::timestamptz),
  ('1220542', 'Entregado', '2026-11-13T16:03:00-03:00'::timestamptz),
  ('1270437', 'Entregado', '2026-11-27T21:02:00-03:00'::timestamptz),
  ('1255879', 'Entregado', '2026-11-24T17:17:00-03:00'::timestamptz)
) as v(id_interno, estado_liquidable, fecha_estado_liquidable)
where e.id_interno = v.id_interno;

-- 5 casos descartados a propósito (NO se marcan liquidables): nuestra
-- base decía "Entregado" pero el historial real de Lightdata nunca
-- muestra un evento de entrega para ellos -- 1249130, 1246666, 1224715,
-- 1292577, 1269371. Quedan con estado_liquidable = null (no facturables),
-- igual que antes de esta migración.

create or replace function public.resumen_liquidacion_clientes(p_tipo_servicio text, p_fecha_inicio date, p_fecha_fin date)
returns table(did_cliente bigint, cantidad_envios integer, monto_estimado numeric)
language sql
stable
as $$
  with precios as (
    select * from public.precios_cliente where tipo_servicio = p_tipo_servicio and activo and vigente_hasta is null
  ),
  envios_normales as (
    select e.did_cliente, count(*) as cantidad, coalesce(sum(pce.precio), 0) as total
    from public.envios e
    join precios pc on pc.did_cliente = e.did_cliente
    join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
    left join public.precios_cliente_envio pce
      on pce.precios_cliente_id = pc.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
    where e.estado_liquidable is not null
      and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
      and coalesce(e.origen, '') <> 'ML TURBO'
    group by e.did_cliente
  ),
  turbo as (
    select e.did_cliente, count(*) as cantidad
    from public.envios e
    join precios pc on pc.did_cliente = e.did_cliente
    where e.estado_liquidable is not null
      and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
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

create or replace function public.resumen_matriz_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_precios record;
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  select * into v_precios from public.precios_cliente
  where did_cliente = p_did_cliente and activo and vigente_hasta is null limit 1;

  return query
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
    and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
    and coalesce(e.origen, '') <> 'ML TURBO'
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
      and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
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

create or replace function public.detalle_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(tipo text, fecha date, cuenta text, direccion text, localidad text, zona text, tamano text, monto numeric, id_venta text, id_interno text, tamano_real text)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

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
    and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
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
    and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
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
