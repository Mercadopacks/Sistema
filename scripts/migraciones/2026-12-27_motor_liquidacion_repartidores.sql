-- Pedido 2026-12-26: motor de Liquidación Repartidores, espejo del motor
-- ya en producción de Liquidación Clientes (2026-11-23f_motor_
-- liquidacion_clientes.sql), adaptado a que los repartidores cobran
-- semanal (Lunes a Domingo, siempre -- no hay "tipo de servicio" ni
-- período configurable) y por envío entregado + colecta + extra/
-- descuento, en vez de por contrato de cliente. `liquidacion_extras_
-- repartidores` ya existía desde esa misma migración vieja, pensada a
-- propósito para este momento -- no se toca acá.

-- 1) Matriz de precio por repartidor x Cordón x Tamaño -- espejo exacto
-- de precios_cliente / precios_cliente_envio, sin despacho/depósito/
-- turbo (exclusivo de clientes Fulfillment).
create table if not exists public.precios_repartidor (
  id bigint generated always as identity primary key,
  chofer_id bigint not null references public.choferes_roster(id),
  activo boolean not null default true,
  vigente_desde timestamptz,
  vigente_hasta timestamptz,
  actualizado_en timestamptz not null default now()
);
create unique index if not exists precios_repartidor_chofer_activo_idx
  on public.precios_repartidor (chofer_id) where activo;

create table if not exists public.precios_repartidor_envio (
  id bigint generated always as identity primary key,
  precios_repartidor_id bigint not null references public.precios_repartidor(id) on delete cascade,
  tamano_paquete_id bigint not null references public.parametros_tamanos_paquete(id),
  cordon_id bigint not null references public.parametros_cordones(id),
  precio numeric not null,
  unique (precios_repartidor_id, tamano_paquete_id, cordon_id)
);
create index if not exists precios_repartidor_envio_precios_idx on public.precios_repartidor_envio (precios_repartidor_id);

alter table public.precios_repartidor enable row level security;
drop policy if exists "precios_repartidor select" on public.precios_repartidor;
create policy "precios_repartidor select" on public.precios_repartidor for select to authenticated using (true);
drop policy if exists "precios_repartidor insert" on public.precios_repartidor;
create policy "precios_repartidor insert" on public.precios_repartidor for insert to authenticated with check (true);
drop policy if exists "precios_repartidor update" on public.precios_repartidor;
create policy "precios_repartidor update" on public.precios_repartidor for update to authenticated using (true) with check (true);
drop policy if exists "precios_repartidor delete" on public.precios_repartidor;
create policy "precios_repartidor delete" on public.precios_repartidor for delete to authenticated using (true);
grant select, insert, update, delete on public.precios_repartidor to authenticated;
grant all on public.precios_repartidor to service_role;

alter table public.precios_repartidor_envio enable row level security;
drop policy if exists "precios_repartidor_envio select" on public.precios_repartidor_envio;
create policy "precios_repartidor_envio select" on public.precios_repartidor_envio for select to authenticated using (true);
drop policy if exists "precios_repartidor_envio insert" on public.precios_repartidor_envio;
create policy "precios_repartidor_envio insert" on public.precios_repartidor_envio for insert to authenticated with check (true);
drop policy if exists "precios_repartidor_envio update" on public.precios_repartidor_envio;
create policy "precios_repartidor_envio update" on public.precios_repartidor_envio for update to authenticated using (true) with check (true);
drop policy if exists "precios_repartidor_envio delete" on public.precios_repartidor_envio;
create policy "precios_repartidor_envio delete" on public.precios_repartidor_envio for delete to authenticated using (true);
grant select, insert, update, delete on public.precios_repartidor_envio to authenticated;
grant all on public.precios_repartidor_envio to service_role;

-- 2) Cabecera de liquidación semanal de un repartidor -- espejo de
-- liquidaciones_clientes, con el agregado de pagado/fecha_pago/
-- quien_pago (columnas "Pagado (Manual)" de la planilla vieja, que acá
-- no tenían todavía ningún lugar).
create table if not exists public.liquidaciones_repartidores (
  id bigint generated always as identity primary key,
  chofer_id bigint not null references public.choferes_roster(id),
  fecha_inicio date not null,
  fecha_fin date not null,
  estado text not null default 'borrador' check (estado in ('borrador', 'generada')),
  total_envios numeric not null default 0,
  cantidad_envios integer not null default 0,
  total_colectas numeric not null default 0,
  cantidad_colectas integer not null default 0,
  total_adicional numeric not null default 0,
  cantidad_adicional integer not null default 0,
  total_descuento numeric not null default 0,
  cantidad_descuento integer not null default 0,
  monto_a_pagar numeric not null default 0,
  pagado boolean not null default false,
  fecha_pago date,
  quien_pago text,
  creado_en timestamptz not null default now(),
  generado_en timestamptz,
  unique (chofer_id, fecha_inicio, fecha_fin)
);
create index if not exists liquidaciones_repartidores_estado_idx on public.liquidaciones_repartidores (estado);
create index if not exists liquidaciones_repartidores_chofer_idx on public.liquidaciones_repartidores (chofer_id);

alter table public.liquidaciones_repartidores enable row level security;
drop policy if exists "liquidaciones_repartidores select" on public.liquidaciones_repartidores;
create policy "liquidaciones_repartidores select" on public.liquidaciones_repartidores for select to authenticated using (true);
drop policy if exists "liquidaciones_repartidores insert" on public.liquidaciones_repartidores;
create policy "liquidaciones_repartidores insert" on public.liquidaciones_repartidores for insert to authenticated with check (true);
drop policy if exists "liquidaciones_repartidores update" on public.liquidaciones_repartidores;
create policy "liquidaciones_repartidores update" on public.liquidaciones_repartidores for update to authenticated using (true) with check (true);
drop policy if exists "liquidaciones_repartidores delete" on public.liquidaciones_repartidores;
create policy "liquidaciones_repartidores delete" on public.liquidaciones_repartidores for delete to authenticated using (true);
grant select, insert, update, delete on public.liquidaciones_repartidores to authenticated;
grant all on public.liquidaciones_repartidores to service_role;

-- 3) Detalle resumen (por grupo/tamaño/cordón) y detalle por ítem
-- individual (envío/colecta/extra/descuento) -- espejo de
-- liquidacion_cliente_detalle / liquidacion_cliente_detalle_envio.
-- Se congelan recién al "generar" (estado='generada'); mientras está en
-- borrador la pantalla calcula al vuelo con calcular_totales_
-- liquidacion_repartidor().
create table if not exists public.liquidacion_repartidor_detalle (
  id bigint generated always as identity primary key,
  liquidacion_repartidor_id bigint not null references public.liquidaciones_repartidores(id) on delete cascade,
  chofer_id bigint not null references public.choferes_roster(id),
  grupo text,
  item text,
  cantidad numeric,
  precio numeric,
  monto numeric,
  orden integer
);
create index if not exists liquidacion_repartidor_detalle_liq_idx on public.liquidacion_repartidor_detalle (liquidacion_repartidor_id);

create table if not exists public.liquidacion_repartidor_detalle_envio (
  id bigint generated always as identity primary key,
  liquidacion_repartidor_id bigint not null references public.liquidaciones_repartidores(id) on delete cascade,
  chofer_id bigint not null references public.choferes_roster(id),
  tipo text not null check (tipo in ('Envío', 'Colecta', 'Extra', 'Descuento')),
  fecha date,
  direccion text,
  localidad text,
  zona text,
  tamano text,
  monto numeric not null default 0,
  id_interno text
);
create index if not exists liquidacion_repartidor_detalle_envio_liq_idx on public.liquidacion_repartidor_detalle_envio (liquidacion_repartidor_id);

alter table public.liquidacion_repartidor_detalle enable row level security;
drop policy if exists "liquidacion_repartidor_detalle select" on public.liquidacion_repartidor_detalle;
create policy "liquidacion_repartidor_detalle select" on public.liquidacion_repartidor_detalle for select to authenticated using (true);
drop policy if exists "liquidacion_repartidor_detalle insert" on public.liquidacion_repartidor_detalle;
create policy "liquidacion_repartidor_detalle insert" on public.liquidacion_repartidor_detalle for insert to authenticated with check (true);
drop policy if exists "liquidacion_repartidor_detalle update" on public.liquidacion_repartidor_detalle;
create policy "liquidacion_repartidor_detalle update" on public.liquidacion_repartidor_detalle for update to authenticated using (true) with check (true);
drop policy if exists "liquidacion_repartidor_detalle delete" on public.liquidacion_repartidor_detalle;
create policy "liquidacion_repartidor_detalle delete" on public.liquidacion_repartidor_detalle for delete to authenticated using (true);
grant select, insert, update, delete on public.liquidacion_repartidor_detalle to authenticated;
grant all on public.liquidacion_repartidor_detalle to service_role;

alter table public.liquidacion_repartidor_detalle_envio enable row level security;
drop policy if exists "liquidacion_repartidor_detalle_envio select" on public.liquidacion_repartidor_detalle_envio;
create policy "liquidacion_repartidor_detalle_envio select" on public.liquidacion_repartidor_detalle_envio for select to authenticated using (true);
drop policy if exists "liquidacion_repartidor_detalle_envio insert" on public.liquidacion_repartidor_detalle_envio;
create policy "liquidacion_repartidor_detalle_envio insert" on public.liquidacion_repartidor_detalle_envio for insert to authenticated with check (true);
drop policy if exists "liquidacion_repartidor_detalle_envio update" on public.liquidacion_repartidor_detalle_envio;
create policy "liquidacion_repartidor_detalle_envio update" on public.liquidacion_repartidor_detalle_envio for update to authenticated using (true) with check (true);
drop policy if exists "liquidacion_repartidor_detalle_envio delete" on public.liquidacion_repartidor_detalle_envio;
create policy "liquidacion_repartidor_detalle_envio delete" on public.liquidacion_repartidor_detalle_envio for delete to authenticated using (true);
grant select, insert, update, delete on public.liquidacion_repartidor_detalle_envio to authenticated;
grant all on public.liquidacion_repartidor_detalle_envio to service_role;

-- 4) Detecta semanas (Lunes a Domingo) ya cerradas con envíos/colectas de
-- un repartidor que todavía no tienen una liquidación "generada" --
-- espejo de liquidaciones_pendientes_clientes().
create or replace function public.liquidaciones_pendientes_repartidores()
returns jsonb
language sql
stable
as $$
  with semanas_envios as (
    select cr.id as chofer_id,
           date_trunc('week', e.fecha_mercadopacks::date)::date as fecha_inicio,
           (date_trunc('week', e.fecha_mercadopacks::date) + interval '6 days')::date as fecha_fin
    from public.envios e
    join public.choferes_roster cr on cr.lightdata_id = e.chofer_lightdata_id
    where e.chofer_lightdata_id is not null
    group by 1, 2, 3
  ),
  semanas_colectas as (
    select cd.chofer_id,
           date_trunc('week', cd.fecha)::date as fecha_inicio,
           (date_trunc('week', cd.fecha) + interval '6 days')::date as fecha_fin
    from public.colectas_diarias cd
    where cd.llego = true
    group by 1, 2, 3
  ),
  todas as (
    select * from semanas_envios
    union
    select * from semanas_colectas
  ),
  cerradas as (
    select * from todas
    where fecha_fin < (now() at time zone 'America/Argentina/Buenos_Aires')::date
  ),
  sin_liquidar as (
    select t.*
    from cerradas t
    where not exists (
      select 1 from public.liquidaciones_repartidores lr
      where lr.chofer_id = t.chofer_id
        and lr.fecha_inicio = t.fecha_inicio
        and lr.fecha_fin = t.fecha_fin
        and lr.estado = 'generada'
    )
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'chofer_id', sl.chofer_id,
    'repartidor', cr2.nombre,
    'fecha_inicio', sl.fecha_inicio,
    'fecha_fin', sl.fecha_fin,
    'borrador_id', (
      select b.id from public.liquidaciones_repartidores b
      where b.chofer_id = sl.chofer_id and b.fecha_inicio = sl.fecha_inicio and b.fecha_fin = sl.fecha_fin
        and b.estado = 'borrador'
      limit 1
    )
  ) order by sl.fecha_inicio desc), '[]'::jsonb)
  from sin_liquidar sl
  join public.choferes_roster cr2 on cr2.id = sl.chofer_id;
$$;
grant execute on function public.liquidaciones_pendientes_repartidores() to authenticated;

-- 5) Calcula los totales de un repartidor en una semana puntual --
-- espejo de calcular_totales_liquidacion_cliente(). Envíos por matriz
-- Cordón x Tamaño vigente del chofer; Colectas ya vienen con monto
-- congelado por día (colectas_diarias.monto); Adicional/Descuento desde
-- liquidacion_extras_repartidores según el signo de su tipo.
create or replace function public.calcular_totales_liquidacion_repartidor(
  p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date
)
returns jsonb
language plpgsql
stable
as $$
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
    coalesce(sum(le.importe) filter (where pte.signo = 'adicional'), 0),
    count(*) filter (where pte.signo = 'adicional'),
    coalesce(sum(le.importe) filter (where pte.signo = 'descuento'), 0),
    count(*) filter (where pte.signo = 'descuento')
    into v_total_adicional, v_cantidad_adicional, v_total_descuento, v_cantidad_descuento
  from public.liquidacion_extras_repartidores le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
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
grant execute on function public.calcular_totales_liquidacion_repartidor(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
