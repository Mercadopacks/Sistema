-- Pedido 2026-12-09: Asistencia de Repartidores tenía 2 problemas de
-- arquitectura:
-- 1. Un repartidor tiene UNA zona/localidades para TODOS sus turnos --
--    no se puede modelar "Andrés hace CABA a las 12:00 y Zona Norte a
--    las 15:00". Se agrega una tabla hija `choferes_roster_turno`
--    (turno + zona + localidades propios por fila), reemplazando a
--    `choferes_roster.turnos` (CSV) + `zona`/`localidades` únicos.
-- 2. `choferes_roster.activo` cumplía 2 roles mezclados: "¿sigue siendo
--    repartidor de la empresa?" (lo usan Extras y Descuentos → Repartidores
--    y el ABM) y "¿se lo convoca hoy a la operación?" (lo usa Asistencia).
--    La convocatoria cambia día a día y activar/desactivar todo el tiempo
--    no es viable -- se agrega `convocar`, exclusivo de Asistencia.
--    `activo` sigue significando "repartidor vigente" en todo lo demás.
--
-- QUÉ MODIFICA:
-- - Tabla nueva `choferes_roster_turno` (aditiva, con RLS/grants mismo
--   patrón que `choferes_roster`).
-- - Columna nueva `choferes_roster.convocar` (aditiva, default true --
--   nadie deja de convocarse por aplicar esta migración).
-- - Backfill: una fila en `choferes_roster_turno` por cada turno del CSV
--   `turnos` de cada repartidor existente, copiando su zona/localidades
--   actual (arrancan todos iguales a hoy; se ajustan a mano en el ABM
--   para los casos tipo Andrés).
-- - `choferes_roster.turnos`/`zona`/`localidades` NO se borran todavía
--   (quedan de respaldo hasta confirmar que todo funciona con la tabla
--   nueva).
--
-- CÓMO REVERTIR: `drop table choferes_roster_turno; alter table
-- choferes_roster drop column convocar;` -- no toca nada más, las
-- columnas viejas (turnos/zona/localidades) siguen intactas.

create table public.choferes_roster_turno (
  id bigint generated always as identity primary key,
  chofer_id bigint not null references public.choferes_roster(id) on delete cascade,
  turno text not null,
  zona text,
  localidades text,
  orden integer not null default 0
);
create index choferes_roster_turno_chofer_id_idx on public.choferes_roster_turno(chofer_id);

alter table public.choferes_roster_turno enable row level security;

create policy choferes_roster_turno_select_autenticados
  on public.choferes_roster_turno for select
  using (true);

create policy choferes_roster_turno_write_admin
  on public.choferes_roster_turno for all
  using (tiene_permiso_vista('admin'))
  with check (tiene_permiso_vista('admin'));

grant select, insert, update, delete on public.choferes_roster_turno to authenticated;
grant usage, select on sequence public.choferes_roster_turno_id_seq to authenticated;

alter table public.choferes_roster
  add column if not exists convocar boolean not null default true;

insert into public.choferes_roster_turno (chofer_id, turno, zona, localidades, orden)
select cr.id, trim(t.turno), cr.zona, cr.localidades, t.ordinality
from public.choferes_roster cr
cross join lateral unnest(string_to_array(cr.turnos, ',')) with ordinality as t(turno, ordinality)
where trim(t.turno) <> '';
