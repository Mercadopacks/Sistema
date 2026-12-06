-- Auditoría 2026-12-06 (continuación): mismo bug de permisos que
-- `precios_cliente` (2026-12-06c) pero en las dos tablas hijas -- la
-- función `resumen_liquidacion_clientes()` (usada por la pantalla
-- Liquidación Clientes) lee `precios_cliente_envio` y `precios_cliente_flete`
-- directo, pero sus únicas policies de SELECT eran `tiene_permiso_vista('admin')`.
-- Un usuario con la vista `liquidacion-clientes` (sin ser admin) hoy recibe
-- 0 filas de estas dos tablas vía RLS, así que el monto calculado le da mal
-- (en $0) en vez de tirar un error visible.
--
-- Se agrega una policy de SELECT adicional (permissive, se suma con OR a la
-- ya existente) para `liquidacion-clientes` -- la de escritura (solo desde
-- Configuración → Clientes) queda intacta, solo admin.

create policy "precios_cliente_envio_select_liquidacion_clientes"
on public.precios_cliente_envio
as permissive
for select
to authenticated
using (tiene_permiso_vista('liquidacion-clientes'));

create policy "precios_cliente_flete_select_liquidacion_clientes"
on public.precios_cliente_flete
as permissive
for select
to authenticated
using (tiene_permiso_vista('liquidacion-clientes'));
