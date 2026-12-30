-- Conciliación de Pagos (repartidores): reemplaza la hoja Pagos_Repartidores
-- + Apps Script de la planilla vieja. Repartir el pago de una liquidación ya
-- generada entre hasta 3 clientes/fletes que le transfieren directo, y
-- dejar registro de quién pagó y cuándo (liquidaciones_repartidores.pagado/
-- fecha_pago/quien_pago ya existían, pensados a propósito para esto).

-- 1) Datos bancarios del repartidor -- mismo lugar que telefono (dato propio
-- de la entidad, se carga en su propio ABM).
alter table public.choferes_roster add column if not exists cuit text;
alter table public.choferes_roster add column if not exists alias_pago text;
alter table public.choferes_roster add column if not exists cbu text;

-- 2) Reparto del pago entre hasta 3 clientes, 1:1 con una liquidación ya
-- generada.
create table if not exists public.liquidacion_repartidor_conciliacion (
  id bigint generated always as identity primary key,
  liquidacion_repartidor_id bigint not null unique references public.liquidaciones_repartidores(id) on delete cascade,
  cliente_1 text,
  monto_1 numeric,
  cliente_2 text,
  monto_2 numeric,
  cliente_3 text,
  monto_3 numeric,
  actualizado_en timestamptz not null default now()
);

alter table public.liquidacion_repartidor_conciliacion enable row level security;
drop policy if exists "liquidacion_repartidor_conciliacion select" on public.liquidacion_repartidor_conciliacion;
create policy "liquidacion_repartidor_conciliacion select" on public.liquidacion_repartidor_conciliacion for select to authenticated using (true);
drop policy if exists "liquidacion_repartidor_conciliacion insert" on public.liquidacion_repartidor_conciliacion;
create policy "liquidacion_repartidor_conciliacion insert" on public.liquidacion_repartidor_conciliacion for insert to authenticated with check (true);
drop policy if exists "liquidacion_repartidor_conciliacion update" on public.liquidacion_repartidor_conciliacion;
create policy "liquidacion_repartidor_conciliacion update" on public.liquidacion_repartidor_conciliacion for update to authenticated using (true) with check (true);
drop policy if exists "liquidacion_repartidor_conciliacion delete" on public.liquidacion_repartidor_conciliacion;
create policy "liquidacion_repartidor_conciliacion delete" on public.liquidacion_repartidor_conciliacion for delete to authenticated using (true);
grant select, insert, update, delete on public.liquidacion_repartidor_conciliacion to authenticated;
grant all on public.liquidacion_repartidor_conciliacion to service_role;
grant usage, select on sequence public.liquidacion_repartidor_conciliacion_id_seq to authenticated;
grant all on sequence public.liquidacion_repartidor_conciliacion_id_seq to service_role;

notify pgrst, 'reload schema';
