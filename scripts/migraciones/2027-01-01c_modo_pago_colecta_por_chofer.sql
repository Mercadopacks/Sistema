-- Pedido 2026-12-30: "Pago colecta" estaba en choferes_roster_turno (un
-- valor posible por cada turno de un mismo chofer), pero conceptualmente es
-- un dato del CHOFER, no del turno (ya lo reconocía el propio comentario de
-- colectas-seguimiento.js desde el 2026-12-16, que tomaba "el primer
-- modo_pago_colecta cargado entre todos los turnos" como aproximación). Se
-- simplifica a un solo valor por chofer, en el ABM pestaña Precios, al lado
-- de `precio_colecta_dia` -- default "punto" (nunca null, para no reabrir el
-- estado "N/A" que ya no tiene sentido ahora que vive junto al monto).
--
-- CÓMO REVERTIR:
--   alter table public.choferes_roster_turno
--     add column if not exists modo_pago_colecta text
--       check (modo_pago_colecta in ('dia', 'punto'));
--   alter table public.choferes_roster drop column modo_pago_colecta;

alter table public.choferes_roster_turno
  add column if not exists modo_pago_colecta_viejo text;
update public.choferes_roster_turno set modo_pago_colecta_viejo = modo_pago_colecta;

alter table public.choferes_roster
  add column if not exists modo_pago_colecta text not null default 'punto'
    check (modo_pago_colecta in ('dia', 'punto'));

-- Backfill: si CUALQUIER turno del chofer ya tenía "dia" cargado, el chofer
-- arranca en "dia" (mismo criterio "el primer valor cargado" que ya usaba
-- colectas-seguimiento.js antes de esta migración).
update public.choferes_roster cr
set modo_pago_colecta = 'dia'
where exists (
  select 1 from public.choferes_roster_turno t
  where t.chofer_id = cr.id and t.modo_pago_colecta_viejo = 'dia'
);

alter table public.choferes_roster_turno drop column modo_pago_colecta_viejo;
alter table public.choferes_roster_turno drop column if exists modo_pago_colecta;
