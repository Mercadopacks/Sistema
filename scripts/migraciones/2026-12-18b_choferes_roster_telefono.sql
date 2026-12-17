-- Pedido 2026-12-18: "Generar mensajes para repartidores" en Colectas ·
-- Planificación arma el texto de WhatsApp por chofer, pero no hay forma de
-- mandárselo con un toque -- choferes_roster no tiene teléfono. Se agrega
-- la columna (nullable, se carga a mano desde el modal de cada chofer) para
-- poder armar un link wa.me con el mensaje ya escrito.

alter table public.choferes_roster
  add column if not exists telefono text;

notify pgrst, 'reload schema';
