-- Pedido 2026-12-18: en Asistencia de Repartidores hubo un caso de
-- "Pallet listo" tildado sin corresponder y no había forma de saber
-- quién lo había marcado ni cuándo -- ningún checkbox de esa pantalla
-- (asiste_soporte, pallet_listo_deposito, confirma_retiro_soporte,
-- llego_deposito, pallet_retirado_deposito) registraba usuario, solo la
-- hora (hora_pallet_listo y análogas). No se puede reconstruir lo ya
-- pasado -- ese dato nunca se guardó -- pero de acá en adelante sí queda.
--
-- Un solo campo jsonb (no 5 columnas "actualizado_por_X") para no tener
-- que migrar de nuevo si en el futuro se agrega otro checkbox auditado:
-- { "pallet_listo_deposito": { "usuario": "Juan Pérez", "hora": "2026-12-18T14:03:00Z" }, ... }

alter table public.asistencia_diaria
  add column if not exists auditoria_checks jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';
