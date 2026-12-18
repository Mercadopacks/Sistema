-- Pedido 2026-12-18: el ABM de Clientes pasa a tener una pestaña
-- "Sucursales" (ubicaciones de la tienda), reemplazando el campo de
-- dirección libre que hoy se carga suelto dentro de cada colecta
-- (clientes_colectas.direccion). La dirección pasa a ser un dato propio
-- del cliente, elegible desde un combo en Colectas · Planificación en
-- vez de tipeada cada vez.
--
-- No se borra nada de clientes_colectas (direccion/localidad/latitud/
-- longitud siguen ahí como snapshot, igual que colectas_diarias
-- congela los datos de clientes_colectas) — solo se agrega la relación
-- nueva. Esto evita reescribir toda la lógica de mapa/geocoding ya
-- construida sobre esas columnas.
--
-- Migración automática confirmada con el usuario: cada dirección
-- ÚNICA ya cargada en clientes_colectas (por did_cliente+direccion) se
-- convierte en 1 sucursal, con su lat/lng ya geocodificada si la tenía.

create table if not exists public.clientes_sucursales (
  id bigint generated always as identity primary key,
  did_cliente bigint not null references public.lightdata_clientes(did),
  nombre text not null,
  direccion text not null,
  localidad text,
  latitud numeric,
  longitud numeric,
  activo boolean not null default true,
  creado_en timestamptz not null default now()
);
create index if not exists clientes_sucursales_cliente_idx on public.clientes_sucursales (did_cliente);

alter table public.clientes_colectas
  add column if not exists sucursal_id bigint references public.clientes_sucursales(id);
create index if not exists clientes_colectas_sucursal_idx on public.clientes_colectas (sucursal_id);

alter table public.clientes_sucursales enable row level security;

create policy "clientes_sucursales select" on public.clientes_sucursales for select to authenticated using (true);
create policy "clientes_sucursales insert" on public.clientes_sucursales for insert to authenticated with check (true);
create policy "clientes_sucursales update" on public.clientes_sucursales for update to authenticated using (true) with check (true);
create policy "clientes_sucursales delete" on public.clientes_sucursales for delete to authenticated using (true);

grant select, insert, update, delete on public.clientes_sucursales to authenticated;
grant all on public.clientes_sucursales to service_role;
grant usage, select on sequence public.clientes_sucursales_id_seq to authenticated;
grant all on sequence public.clientes_sucursales_id_seq to service_role;

-- Migración automática: 1 sucursal por cada (did_cliente, direccion)
-- única ya cargada en clientes_colectas. El nombre por defecto usa la
-- localidad si existe (ej. "GBA1"), o "Sucursal N" si no — editable
-- después desde la pestaña nueva.
with distintas as (
  select
    did_cliente,
    direccion,
    min(localidad) as localidad,
    min(latitud) as latitud,
    min(longitud) as longitud,
    row_number() over (partition by did_cliente order by min(id)) as nro
  from public.clientes_colectas
  group by did_cliente, direccion
)
insert into public.clientes_sucursales (did_cliente, nombre, direccion, localidad, latitud, longitud)
select
  did_cliente,
  coalesce(nullif(localidad, ''), 'Sucursal ' || nro),
  direccion,
  localidad,
  latitud,
  longitud
from distintas;

update public.clientes_colectas cc
set sucursal_id = cs.id
from public.clientes_sucursales cs
where cs.did_cliente = cc.did_cliente
  and cs.direccion = cc.direccion;

notify pgrst, 'reload schema';
