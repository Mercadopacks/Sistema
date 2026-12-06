-- Auditoría 2026-12-06 (permisos por vista vs. tabla real que se toca):
-- `remitos.js` (vista `remitos`) actualiza `fallidos_seguimiento.estatus`
-- al generar un remito (-> 'devuelto_tienda') y al anularlo
-- (-> 'recibido_planta'), pero la policy de UPDATE de esa tabla solo
-- dejaba pasar a `tiene_permiso_vista('fallidos')`. Un usuario con acceso a
-- `remitos` pero no a `fallidos` puede hoy insertar el remito/detalle (esas
-- tablas sí están gateadas a 'remitos'), pero el update de estatus es
-- bloqueado por RLS SIN error visible (un `.update()` que no matchea
-- ninguna fila por RLS no tira excepción) -- el remito queda grabado pero
-- el envío nunca cambia de estado. Mismo patrón que el bug de "Dirección
-- no se ve" (2026-12-06): una policy quedó escrita pensando en un solo
-- módulo y no se actualizó cuando otro módulo pasó a depender de la misma
-- tabla.

drop policy if exists "fallidos_seguimiento_update" on public.fallidos_seguimiento;
create policy "fallidos_seguimiento_update"
on public.fallidos_seguimiento
as permissive
for update
to authenticated
using (tiene_permiso_vista('fallidos') or tiene_permiso_vista('remitos'))
with check (tiene_permiso_vista('fallidos') or tiene_permiso_vista('remitos'));
