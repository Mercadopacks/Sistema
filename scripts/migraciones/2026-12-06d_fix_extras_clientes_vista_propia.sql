-- Auditoría 2026-12-06: `extras-liquidacion.js` (modo "cliente") hace
-- insert/update/delete directo sobre `liquidacion_extras_clientes` desde la
-- vista `extras-liquidacion-clientes` -- vista que existe separada de
-- `admin` a propósito (ver comentario 2026-11-23 en js/core/sesion.js:
-- "2 vistas separadas... para que 'Vistas permitidas' le dé acceso a una
-- sin la otra"). Pero las policies de escritura de esa tabla seguían
-- pidiendo `tiene_permiso_vista('admin')`, así que un usuario al que
-- Usuarios le dio justo esa vista (sin 'admin') no podía escribir nada --
-- la vista que el propio sistema ofrece para delegar ese permiso no
-- funcionaba.
--
-- `tiene_permiso_vista('extras-liquidacion-clientes')` sigue dejando pasar
-- a un admin real (es_admin bypasea el nombre de vista adentro de la
-- función), así que esto no le quita acceso a nadie que ya lo tuviera.

drop policy if exists "liquidacion_extras_clientes insert" on public.liquidacion_extras_clientes;
create policy "liquidacion_extras_clientes insert"
on public.liquidacion_extras_clientes
as permissive
for insert
to authenticated
with check (tiene_permiso_vista('extras-liquidacion-clientes'));

drop policy if exists "liquidacion_extras_clientes update" on public.liquidacion_extras_clientes;
create policy "liquidacion_extras_clientes update"
on public.liquidacion_extras_clientes
as permissive
for update
to authenticated
using (tiene_permiso_vista('extras-liquidacion-clientes'))
with check (tiene_permiso_vista('extras-liquidacion-clientes'));

drop policy if exists "liquidacion_extras_clientes delete" on public.liquidacion_extras_clientes;
create policy "liquidacion_extras_clientes delete"
on public.liquidacion_extras_clientes
as permissive
for delete
to authenticated
using (tiene_permiso_vista('extras-liquidacion-clientes'));
