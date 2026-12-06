-- Auditoría 2026-12-06: `liquidacion-clientes.js` (vista `liquidacion-clientes`,
-- pensada para NO exigir 'admin' -- es un sector distinto) lee directo de
-- `precios_cliente` tres veces (lista de clientes por servicio, totales de
-- despacho/depósito). La única policy de esa tabla es `tiene_permiso_vista('admin')`
-- para TODO (select incluido), así que un usuario con `liquidacion-clientes`
-- pero sin `admin` vería la pantalla en el sidebar pero vacía/rota.
--
-- Fix: se agrega una policy de SELECT adicional (permissive, se suma con OR
-- a la ya existente) para `liquidacion-clientes` -- la de escritura
-- (insert/update/delete, hoy solo desde Configuración → Clientes) queda
-- intacta, solo admin.

create policy "precios_cliente_select_liquidacion_clientes"
on public.precios_cliente
as permissive
for select
to authenticated
using (tiene_permiso_vista('liquidacion-clientes'));
