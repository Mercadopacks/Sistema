-- Pedido 2026-12-06/07: "cambio un precio en el ABM de Clientes y una
-- liquidación YA GENERADA cambia su desglose" + "no hay historial de
-- precios, ¿cómo recalculás algo que cruza una fecha de cambio?" + "hay
-- que poder sacar reportes de cuánto se liquidó/cobró por período".
--
-- Causa raíz (ver análisis completo en el plan de esta tarea):
-- 1. `precios_cliente`/`_envio`/`_flete` nunca guardaban historial --
--    js/admin/clientes.js pisaba la cabecera (upsert) y borraba+recreaba
--    las filas hijas en cada guardado. Cualquier cálculo (generado o no)
--    usaba siempre el precio de HOY, sin importar la fecha del envío.
-- 2. El desglose de una liquidación ya generada (`resumen_matriz_
--    liquidacion_cliente`/tarjetas) nunca se congelaba -- solo el total
--    (`liquidaciones_clientes.monto_a_pagar`) quedaba fijo. Investigado:
--    "Liquidación Consolidada" probó un esquema de snapshot
--    (2026-11-26b) pero lo abandonó por completo en 2026-11-26i a favor
--    de recompute en vivo -- no había ningún patrón vigente para copiar,
--    se diseña acá de cero.
--
-- Fix, en 2 mecanismos complementarios:
-- A) Historial de precios con vigencia: cada guardado del ABM cierra la
--    generación anterior (vigente_hasta=now()) y crea una fila nueva
--    (nuevo id) en `precios_cliente`; `precios_cliente_envio`/`_flete`
--    quedan atados para siempre al id de su generación (nunca se tocan).
--    Las funciones de cálculo pasan de "la fila actual del cliente" a
--    "la fila vigente en la fecha de CADA envío" (join lateral).
-- B) Snapshot congelado en `liquidacion_cliente_detalle`: al generar, se
--    congela exactamente el desglose que se vio/confirmó -- de ahí en
--    más esa liquidación nunca vuelve a recalcularse en vivo (ni con
--    historial correcto, por las dudas de que algo más cambie después:
--    reclasificación de un envío, corrección de un dato, etc.).
--
-- De paso (pedido explícito, comparado contra la hoja "Control de Pagos
-- Semanal" que hoy reemplaza esto): se agrega el modelo de datos de
-- seguimiento de pagos/cobranza (sin pantalla todavía).

-- ============================================================
-- A. Historial de precios (vigencia) en precios_cliente
-- ============================================================

alter table public.precios_cliente add column if not exists vigente_desde timestamptz not null default now();
alter table public.precios_cliente add column if not exists vigente_hasta timestamptz;

-- Las generaciones YA EXISTENTES valen "desde siempre" hasta ahora -- si
-- quedaran con vigente_desde=now() (el default de la columna), cualquier
-- envío ya entregado ANTES de esta migración no matchearía ninguna
-- generación al buscar "el precio vigente en su fecha" (vigente_desde
-- quedaría en el futuro respecto a la fecha del envío) y se le calcularía
-- precio $0 -- la única generación que existió siempre para esos envíos
-- es esta.
update public.precios_cliente set vigente_desde = '-infinity' where vigente_hasta is null;

alter table public.precios_cliente drop constraint if exists precios_cliente_did_cliente_key;
create unique index if not exists precios_cliente_vigente_unica
  on public.precios_cliente(did_cliente) where vigente_hasta is null;

-- ============================================================
-- B. Snapshot congelado de liquidaciones generadas
-- ============================================================

create table if not exists public.liquidacion_cliente_detalle (
  id bigint generated always as identity primary key,
  liquidacion_cliente_id bigint not null references public.liquidaciones_clientes(id) on delete cascade,
  did_cliente bigint not null references public.lightdata_clientes(did),
  grupo text not null,
  item text not null,
  cantidad numeric,
  precio numeric,
  monto numeric not null default 0,
  orden integer not null default 0
);
create index if not exists liquidacion_cliente_detalle_liquidacion_idx
  on public.liquidacion_cliente_detalle(liquidacion_cliente_id);

alter table public.liquidacion_cliente_detalle enable row level security;

create policy "liquidacion_cliente_detalle select" on public.liquidacion_cliente_detalle
  for select to authenticated
  using (public.puede_ver_envio_de_cliente(did_cliente));
create policy "liquidacion_cliente_detalle insert" on public.liquidacion_cliente_detalle
  for insert to authenticated
  with check (public.tiene_permiso_vista('admin'));
create policy "liquidacion_cliente_detalle update" on public.liquidacion_cliente_detalle
  for update to authenticated
  using (public.tiene_permiso_vista('admin')) with check (public.tiene_permiso_vista('admin'));
create policy "liquidacion_cliente_detalle delete" on public.liquidacion_cliente_detalle
  for delete to authenticated
  using (public.tiene_permiso_vista('admin'));

grant select, insert, update, delete on public.liquidacion_cliente_detalle to authenticated;
grant all on public.liquidacion_cliente_detalle to service_role;
grant usage on sequence public.liquidacion_cliente_detalle_id_seq to authenticated, service_role;

-- Backfill: las liquidaciones generadas/anuladas que ya existen hoy no
-- tienen snapshot. Se congelan una sola vez, con el desglose que arma la
-- función YA CORREGIDA de este mismo archivo (más abajo) -- no es
-- perfecto para las que ya sufrieron un cambio de precio hasta este
-- momento (ese dato ya se perdió, no hay forma de recuperarlo), pero
-- iguala a TODAS las liquidaciones generadas (viejas y nuevas) al mismo
-- comportamiento desde acá en más: ninguna vuelve a cambiar.

-- ============================================================
-- C. Modelo de pagos/cobranza (solo esquema, sin pantalla todavía)
-- ============================================================

alter table public.liquidaciones_clientes add column if not exists numero_factura text;

create table if not exists public.liquidacion_cliente_pago (
  id bigint generated always as identity primary key,
  liquidacion_cliente_id bigint not null references public.liquidaciones_clientes(id) on delete cascade,
  did_cliente bigint not null references public.lightdata_clientes(did),
  fecha_pago date not null,
  monto numeric not null,
  observaciones text,
  creado_en timestamptz not null default now(),
  creado_por uuid references auth.users(id)
);
create index if not exists liquidacion_cliente_pago_liquidacion_idx
  on public.liquidacion_cliente_pago(liquidacion_cliente_id);

alter table public.liquidacion_cliente_pago enable row level security;

create policy "liquidacion_cliente_pago select" on public.liquidacion_cliente_pago
  for select to authenticated
  using (public.puede_ver_envio_de_cliente(did_cliente));
create policy "liquidacion_cliente_pago insert" on public.liquidacion_cliente_pago
  for insert to authenticated
  with check (public.tiene_permiso_vista('admin'));
create policy "liquidacion_cliente_pago update" on public.liquidacion_cliente_pago
  for update to authenticated
  using (public.tiene_permiso_vista('admin')) with check (public.tiene_permiso_vista('admin'));
create policy "liquidacion_cliente_pago delete" on public.liquidacion_cliente_pago
  for delete to authenticated
  using (public.tiene_permiso_vista('admin'));

grant select, insert, update, delete on public.liquidacion_cliente_pago to authenticated;
grant all on public.liquidacion_cliente_pago to service_role;
grant usage on sequence public.liquidacion_cliente_pago_id_seq to authenticated, service_role;

-- ============================================================
-- D. Las 3 funciones de cálculo: precio vigente EN LA FECHA DE CADA
--    ENVÍO (join lateral), no "el precio de hoy"
-- ============================================================

create or replace function public.resumen_liquidacion_clientes(p_tipo_servicio text, p_fecha_inicio date, p_fecha_fin date)
 returns table(did_cliente bigint, cantidad_envios integer, monto_estimado numeric)
 language sql
 stable
as $function$
  with precios_actual as (
    -- "Qué clientes están configurados HOY para este tipo de servicio" --
    -- uso de listado, no de precio histórico.
    select * from public.precios_cliente where tipo_servicio = p_tipo_servicio and activo and vigente_hasta is null
  ),
  envios_normales as (
    select e.did_cliente, count(*) as cantidad, coalesce(sum(pce.precio), 0) as total
    from public.envios e
    join precios_actual pa on pa.did_cliente = e.did_cliente
    join lateral (
      select * from public.precios_cliente pc
      where pc.did_cliente = e.did_cliente and pc.activo
        and pc.vigente_desde <= e.fecha_estado
        and (pc.vigente_hasta is null or pc.vigente_hasta > e.fecha_estado)
      order by pc.vigente_desde desc
      limit 1
    ) pc on true
    join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
    left join public.precios_cliente_envio pce
      on pce.precios_cliente_id = pc.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
    where upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
      and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
      and coalesce(e.origen, '') <> 'ML TURBO'
    group by e.did_cliente
  ),
  turbo as (
    select e.did_cliente, count(*) as cantidad, coalesce(sum(pc.precio_turbo_envio), 0) as total_turbo
    from public.envios e
    join precios_actual pa on pa.did_cliente = e.did_cliente
    join lateral (
      select * from public.precios_cliente pc
      where pc.did_cliente = e.did_cliente and pc.activo
        and pc.vigente_desde <= e.fecha_estado
        and (pc.vigente_hasta is null or pc.vigente_hasta > e.fecha_estado)
      order by pc.vigente_desde desc
      limit 1
    ) pc on true
    where upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
      and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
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
    pa.did_cliente,
    (coalesce(en.cantidad, 0) + coalesce(tb.cantidad, 0))::int as cantidad_envios,
    coalesce(en.total, 0)
      + coalesce(tb.total_turbo, 0)
      + coalesce(ex.adicional, 0) - coalesce(ex.descuento, 0)
      + case when pa.tipo_servicio = 'fulfillment'
             then (coalesce(en.cantidad, 0) + coalesce(tb.cantidad, 0)) * coalesce(pa.precio_despacho_envio, 0)
             else 0 end
      as monto_estimado
  from precios_actual pa
  left join envios_normales en on en.did_cliente = pa.did_cliente
  left join turbo tb on tb.did_cliente = pa.did_cliente
  left join extras ex on ex.did_cliente = pa.did_cliente;
$function$;

create or replace function public.resumen_matriz_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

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
  left join lateral (
    select * from public.precios_cliente pc
    where pc.did_cliente = e.did_cliente and pc.activo
      and pc.vigente_desde <= e.fecha_estado
      and (pc.vigente_hasta is null or pc.vigente_hasta > e.fecha_estado)
    order by pc.vigente_desde desc
    limit 1
  ) pc on true
  left join public.precios_cliente_envio pce
    on pce.precios_cliente_id = pc.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
  where e.did_cliente = p_did_cliente
    and upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
    and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
    and coalesce(e.origen, '') <> 'ML TURBO'
  group by coalesce(co.nombre, 'Sin cordón asignar'), coalesce(co.orden, 99),
           (case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end),
           (case when e.tamano = 'Pequeño' then 1 else 2 end)

  union all

  select 'Extras', 'Turbos',
         cnt.cantidad::numeric, cnt.precio_turbo, cnt.total_turbo,
         900
  from (
    select count(*) as cantidad, max(pc.precio_turbo_envio) as precio_turbo,
           coalesce(sum(pc.precio_turbo_envio), 0) as total_turbo
    from public.envios e
    join lateral (
      select * from public.precios_cliente pc
      where pc.did_cliente = e.did_cliente and pc.activo
        and pc.vigente_desde <= e.fecha_estado
        and (pc.vigente_hasta is null or pc.vigente_hasta > e.fecha_estado)
      order by pc.vigente_desde desc
      limit 1
    ) pc on true
    where e.did_cliente = p_did_cliente
      and upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
      and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
      and e.origen = 'ML TURBO'
  ) cnt

  union all

  -- Colectas: ítem cargado a mano en liquidacion_extras_clientes (igual
  -- que Adicionales/Descuentos), nunca calculado a partir de fechas de
  -- envíos -- no necesita precio histórico.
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
$function$;

create or replace function public.detalle_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(tipo text, fecha date, cuenta text, direccion text, localidad text, zona text, tamano text, monto numeric, id_venta text, id_interno text, tamano_real text)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  return query
  select 'Envío'::text, e.fecha_estado::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pce.precio,
         e.id_venta_ml, e.id_interno, e.tamano
  from public.envios e
  join lateral (
    select * from public.precios_cliente pc
    where pc.did_cliente = e.did_cliente and pc.activo
      and pc.vigente_desde <= e.fecha_estado
      and (pc.vigente_hasta is null or pc.vigente_hasta > e.fecha_estado)
    order by pc.vigente_desde desc
    limit 1
  ) pc on true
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
    and upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
    and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
    and coalesce(e.origen, '') <> 'ML TURBO'

  union all

  select 'Turbo', e.fecha_estado::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pc.precio_turbo_envio,
         e.id_venta_ml, e.id_interno, e.tamano
  from public.envios e
  join lateral (
    select * from public.precios_cliente pc
    where pc.did_cliente = e.did_cliente and pc.activo
      and pc.vigente_desde <= e.fecha_estado
      and (pc.vigente_hasta is null or pc.vigente_hasta > e.fecha_estado)
    order by pc.vigente_desde desc
    limit 1
  ) pc on true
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
    and upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
    and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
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
$function$;

-- Backfill de snapshots (ver sección B) -- corre ACA, después de instalar
-- la función corregida de arriba.
insert into public.liquidacion_cliente_detalle (liquidacion_cliente_id, did_cliente, grupo, item, cantidad, precio, monto, orden)
select lc.id, lc.did_cliente, r.grupo, r.item, r.cantidad, r.precio, r.monto, r.orden
from public.liquidaciones_clientes lc
cross join lateral public.resumen_matriz_liquidacion_cliente(lc.did_cliente, lc.fecha_inicio, lc.fecha_fin) r
where lc.estado in ('generada', 'anulada')
  and not exists (select 1 from public.liquidacion_cliente_detalle d where d.liquidacion_cliente_id = lc.id);
