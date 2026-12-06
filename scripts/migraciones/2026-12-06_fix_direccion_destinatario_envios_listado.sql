-- Pedido 2026-12-06: un usuario tipo_usuario='cliente' con acceso a la
-- sección "Envíos" (vista `envios-listado`) ve todos los datos del envío
-- EXCEPTO la dirección.
--
-- Causa: `envios_contacto_destinatario` tiene una policy PERMISSIVE
-- "fallidos leen direccion de destinatario" que solo deja pasar filas si
-- `tiene_permiso_vista('fallidos')` es true. Un cliente con `envios-listado`
-- en `vistas_permitidas` pero SIN `fallidos` no cumple esa condición, y como
-- es la única policy permissive de la tabla, ninguna fila de dirección es
-- visible para él (confirmado simulando el rol real: `envios` sí trae
-- filas, `envios_contacto_destinatario` trae 0).
--
-- Fix: la misma policy, agregando `envios-listado` y `remitos` (que también
-- muestra Dirección en su propia grilla) a la lista de vistas que habilitan
-- ver la dirección del destinatario.

drop policy if exists "fallidos leen direccion de destinatario" on public.envios_contacto_destinatario;
create policy "fallidos leen direccion de destinatario"
on public.envios_contacto_destinatario
as permissive
for select
to authenticated
using (
  tiene_permiso_vista('fallidos')
  or tiene_permiso_vista('envios-listado')
  or tiene_permiso_vista('remitos')
);
