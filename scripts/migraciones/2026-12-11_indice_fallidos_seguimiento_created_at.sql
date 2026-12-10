-- Pedido 2026-12-11 (rendimiento de "Fallidos y Cambios", reporte del
-- usuario: pantalla lenta + primera carga en 0): auditando el camino de
-- carga completo (js/pantallas/fallidos.js) se encontró que
-- `fallidos_seguimiento` tiene índice sobre `id_interno`
-- (2026-11-16_fallidos_cambios.sql) pero NO sobre `created_at`, que es
-- exactamente la columna que filtra `cargarFallidos()` (Query B,
-- `.gte("created_at", ...).lt("created_at", ...)`) en cada entrada a la
-- pantalla. Hoy no pesa (tabla chica), pero es el único filtro de fecha
-- de toda la pantalla sin índice de respaldo -- igual criterio que
-- 2026-11-18_indices_envios_fallidos.sql para `envios`.
--
-- QUÉ MODIFICA: 1 índice nuevo (aditivo, no bloquea escrituras -- tabla
-- chica, no hace falta CONCURRENTLY).
--
-- CÓMO REVERTIR: drop index public.fallidos_seguimiento_created_at_idx;

create index if not exists fallidos_seguimiento_created_at_idx
  on public.fallidos_seguimiento (created_at);
