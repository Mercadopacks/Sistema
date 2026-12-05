-- Pedido 2026-12-05 (2da vuelta): poder anular un remito ya generado y
-- revertir la operación (los envíos vuelven a aparecer como candidatos,
-- fallidos_seguimiento vuelve a 'recibido_planta'). El remito NO se borra
-- -- queda en el historial marcado como anulado, para poder consultarlo a
-- futuro (mismo criterio que el resto del feature: nada se destruye).
--
-- `remito_detalle.fallidos_seguimiento_id` permite revertir por id exacto
-- en vez de por id_interno+estatus (más preciso: un id_interno puede tener
-- más de una fila en fallidos_seguimiento, ej. duplicado). Los remitos ya
-- generados antes de esta migración van a tener esta columna en null --
-- remitos.js tiene un fallback por id_interno para ese caso.

alter table public.remitos add column if not exists anulado_en timestamptz;
alter table public.remitos add column if not exists anulado_por uuid references auth.users(id);

alter table public.remito_detalle add column if not exists fallidos_seguimiento_id bigint references public.fallidos_seguimiento(id);

drop policy if exists "remitos update por permiso" on public.remitos;
create policy "remitos update por permiso" on public.remitos
  for update to authenticated
  using (public.tiene_permiso_vista('remitos'))
  with check (public.tiene_permiso_vista('remitos'));

grant update on public.remitos to authenticated;
