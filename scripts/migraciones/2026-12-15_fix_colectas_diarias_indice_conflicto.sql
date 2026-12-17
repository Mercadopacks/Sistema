-- Fix bug reportado 2026-12-15: "Generar colectas de hoy" (Colectas ·
-- Seguimiento) tira error siempre al tocar el botón.
--
-- CAUSA: `2026-12-10_modulo_colectas.sql` creó el índice único de
-- `colectas_diarias` como PARCIAL (`where not extra`), pero
-- `js/pantallas/colectas-seguimiento.js` hace
-- `sb.from("colectas_diarias").upsert(payload, { onConflict: "fecha,
-- colectas_asignacion_id", ignoreDuplicates: true })` — supabase-js arma
-- un `ON CONFLICT (fecha, colectas_asignacion_id) DO NOTHING` SIN la
-- cláusula `WHERE NOT extra`, y Postgres no puede usar un índice único
-- PARCIAL como árbitro de un `ON CONFLICT` que no repite su propio
-- predicado: tira error 42P10 "there is no unique or exclusion constraint
-- matching the ON CONFLICT specification" en cada intento de generar.
--
-- FIX: el predicado parcial en realidad no hacía falta para el
-- comportamiento buscado — en Postgres un UNIQUE normal ya no choca
-- entre dos filas con `colectas_asignacion_id` NULL (los NULL nunca se
-- consideran iguales), que es exactamente el caso de las colectas
-- "extra" (siempre tienen `colectas_asignacion_id = null`). Se reemplaza
-- el índice parcial por uno normal sobre las mismas 2 columnas, que sí
-- puede usarse como árbitro de `ON CONFLICT (fecha, colectas_asignacion_id)`
-- y preserva el mismo efecto práctico (dedup solo entre filas generadas
-- desde la misma asignación, nunca entre extras).
--
-- QUÉ MODIFICA: reemplaza 1 índice de `colectas_diarias` (no toca RLS ni
-- grants, ya correctos desde la migración original).
--
-- CÓMO REVERTIR:
--   drop index if exists public.colectas_diarias_unica_por_dia;
--   create unique index colectas_diarias_unica_por_dia
--     on public.colectas_diarias (fecha, colectas_asignacion_id)
--     where not extra;

drop index if exists public.colectas_diarias_unica_por_dia;

create unique index if not exists colectas_diarias_unica_por_dia
  on public.colectas_diarias (fecha, colectas_asignacion_id);

notify pgrst, 'reload schema';
