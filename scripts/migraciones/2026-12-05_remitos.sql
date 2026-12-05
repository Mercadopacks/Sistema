-- Pedido 2026-12-05: subsección "Remitos" dentro de Fallidos y Cambios —
-- junta los envíos ya `recibido_planta` (en fallidos_seguimiento) para
-- devolverlos físicamente a la tienda, genera un PDF imprimible, y deja
-- historial de qué remito se mandó y cuándo. No hace falta tocar
-- `fallidos_seguimiento` (el estado `devuelto_tienda` ya existe en su
-- check constraint desde 2026-11-16) — solo 2 tablas nuevas.
--
-- `remito_detalle` es un snapshot real (no recalculado en vivo como
-- Liquidaciones) -- acá sí importa saber EXACTAMENTE qué envíos iban en
-- cada remito aunque después cambie algo de ese envío.
create table if not exists public.remitos (
  id bigint generated always as identity primary key,
  cliente text not null,              -- tienda a la que vuelve (mismo texto que envios.cliente)
  cantidad_envios integer not null default 0,
  creado_en timestamptz not null default now(),
  creado_por uuid references auth.users(id) default auth.uid(),
  observaciones text
);

create table if not exists public.remito_detalle (
  id bigint generated always as identity primary key,
  remito_id bigint not null references public.remitos(id),
  id_interno text not null references public.envios(id_interno),
  unique (remito_id, id_interno)
);

create index if not exists remito_detalle_remito_id_idx on public.remito_detalle(remito_id);
create index if not exists remito_detalle_id_interno_idx on public.remito_detalle(id_interno);

alter table public.remitos enable row level security;
alter table public.remito_detalle enable row level security;

-- Mismo criterio que envios_contacto_destinatario (2026-11-19h): gate por
-- vista, vía tiene_permiso_vista() (2026-11-19_auditoria_arquitectura.sql).
drop policy if exists "remitos select por permiso" on public.remitos;
create policy "remitos select por permiso" on public.remitos
  for select to authenticated using (public.tiene_permiso_vista('remitos'));
drop policy if exists "remitos insert por permiso" on public.remitos;
create policy "remitos insert por permiso" on public.remitos
  for insert to authenticated with check (public.tiene_permiso_vista('remitos'));

drop policy if exists "remito_detalle select por permiso" on public.remito_detalle;
create policy "remito_detalle select por permiso" on public.remito_detalle
  for select to authenticated using (public.tiene_permiso_vista('remitos'));
drop policy if exists "remito_detalle insert por permiso" on public.remito_detalle;
create policy "remito_detalle insert por permiso" on public.remito_detalle
  for insert to authenticated with check (public.tiene_permiso_vista('remitos'));

-- `generated always as identity` no necesita grant de sequence aparte
-- (el insert privilege sobre la tabla ya alcanza, mismo criterio que
-- fallidos_seguimiento en 2026-11-16_fallidos_cambios.sql).
grant select, insert on public.remitos to authenticated;
grant select, insert on public.remito_detalle to authenticated;
