-- Módulo Colectas (pedido 2026-12-09/10): hoy "colectas" vive desarmado
-- (clientes_colectas = dirección/turno/días/hora, sin chofer asignado
-- ni seguimiento operativo del día -- eso vive en una planilla de
-- Google Sheets aparte). Esta migración arma el esquema para las dos
-- pantallas nuevas (Planificación / Seguimiento de Colectas), ver
-- `Modulo_Colectas_Especificacion (1).md` y el plan aprobado 2026-12-09.
--
-- Decisiones de diseño (confirmadas con el usuario):
--   - El modo de pago (día completo vs. por punto) se configura por
--     chofer/turno -- no varía colecta por colecta para un mismo
--     chofer -- por eso vive en `choferes_roster_turno`, no en la
--     asignación.
--   - El precio SÍ se fija por cada asignación chofer<->colecta (un
--     mismo chofer puede cobrar distinto en cada tienda) -- vive en
--     `colectas_asignacion`.
--   - `colectas_diarias` (operación del día) congela `direccion` y
--     `monto` al generarse -- mismo criterio que
--     `liquidacion_cliente_detalle`: un cambio posterior en
--     `clientes_colectas`/`colectas_asignacion` nunca reescribe un día
--     ya operado.
--   - Nunca asociación polimórfica -- FKs explícitas, tablas hijas por
--     entidad, igual que `choferes_roster_turno`/`liquidacion_extras_*`.
--
-- QUÉ MODIFICA: 2 columnas nuevas (aditivas) + 2 tablas nuevas + RLS +
-- 2 filas nuevas en `parametros_vistas` (catálogo de vistas para
-- `tiene_permiso_vista()`).
--
-- CÓMO REVERTIR:
--   drop table public.colectas_diarias;
--   drop table public.colectas_asignacion;
--   alter table public.choferes_roster_turno drop column modo_pago_colecta;
--   alter table public.clientes_colectas drop column latitud, drop column longitud;
--   delete from public.parametros_vistas where clave in ('colectas-planificacion','colectas-seguimiento');

-- 1) Lat/lng para el mapa (nullable -- se completan con un script de
-- geocoding aparte, pendiente de una API key que todavía no tenemos).
alter table public.clientes_colectas
  add column if not exists latitud numeric,
  add column if not exists longitud numeric;

-- 2) Modo de pago de colectas, por chofer/turno.
alter table public.choferes_roster_turno
  add column if not exists modo_pago_colecta text
    check (modo_pago_colecta in ('dia', 'punto'));

-- 3) Asignación planificada: qué chofer(es) cubren cada colecta
-- (dirección+turno de clientes_colectas) y a qué precio.
create table if not exists public.colectas_asignacion (
  id bigint generated always as identity primary key,
  clientes_colectas_id bigint not null references public.clientes_colectas(id) on delete cascade,
  chofer_id bigint not null references public.choferes_roster(id),
  precio numeric not null,
  activo boolean not null default true,
  creado_en timestamptz not null default now()
);
create index if not exists colectas_asignacion_colecta_idx on public.colectas_asignacion (clientes_colectas_id);
create index if not exists colectas_asignacion_chofer_idx on public.colectas_asignacion (chofer_id);
-- Único parcial: no duplicar la misma asignación activa (si se borra y
-- se vuelve a agregar, activo=false en la vieja no choca con la nueva).
create unique index if not exists colectas_asignacion_unica_activa
  on public.colectas_asignacion (clientes_colectas_id, chofer_id)
  where activo;

alter table public.colectas_asignacion enable row level security;
create policy colectas_asignacion_select_autenticados on public.colectas_asignacion
  for select to authenticated using (true);
create policy colectas_asignacion_write_admin on public.colectas_asignacion
  for all to authenticated
  using (public.tiene_permiso_vista('admin'))
  with check (public.tiene_permiso_vista('admin'));

grant select, insert, update, delete on public.colectas_asignacion to authenticated;
grant all on public.colectas_asignacion to service_role;
grant usage, select on sequence public.colectas_asignacion_id_seq to authenticated, service_role;

-- 4) Operación del día (equivalente a "Registro_Colectas" de la
-- planilla): se genera a partir de colectas_asignacion, y a partir de
-- ahí vive independiente (snapshot congelado).
create table if not exists public.colectas_diarias (
  id bigint generated always as identity primary key,
  fecha date not null,
  colectas_asignacion_id bigint references public.colectas_asignacion(id),
  chofer_id bigint not null references public.choferes_roster(id),
  did_cliente bigint references public.lightdata_clientes(did),
  direccion text not null,
  turno text,
  hora_colecta time,
  llego boolean not null default false,
  hora_llegada timestamptz,
  monto numeric not null,
  extra boolean not null default false,
  observacion text,
  creado_en timestamptz not null default now()
);
create index if not exists colectas_diarias_fecha_idx on public.colectas_diarias (fecha);
create index if not exists colectas_diarias_chofer_fecha_idx on public.colectas_diarias (chofer_id, fecha);
-- Para poder "Generar colectas de hoy" varias veces sin duplicar (igual
-- que el punto 1 de los criterios de aceptación del documento).
create unique index if not exists colectas_diarias_unica_por_dia
  on public.colectas_diarias (fecha, colectas_asignacion_id)
  where not extra;

alter table public.colectas_diarias enable row level security;
create policy colectas_diarias_select_autenticados on public.colectas_diarias
  for select to authenticated using (true);
create policy colectas_diarias_write_vista on public.colectas_diarias
  for all to authenticated
  using (public.tiene_permiso_vista('colectas-seguimiento'))
  with check (public.tiene_permiso_vista('colectas-seguimiento'));

grant select, insert, update, delete on public.colectas_diarias to authenticated;
grant all on public.colectas_diarias to service_role;
grant usage, select on sequence public.colectas_diarias_id_seq to authenticated, service_role;

-- 5) Catálogo de vistas (para el nav y tiene_permiso_vista) -- mismo
-- criterio que el resto de pantallas internas (no clientes, no
-- repartidores): visible solo para administrativos.
insert into public.parametros_vistas (clave, label, visible_para_clientes, visible_para_administrativos, visible_para_repartidores)
values
  ('colectas-planificacion', 'Colectas · Planificación', false, true, false),
  ('colectas-seguimiento', 'Colectas · Seguimiento', false, true, false)
on conflict (clave) do nothing;

notify pgrst, 'reload schema';
