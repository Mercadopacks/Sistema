-- Pedido 2026-12-28: siguen faltando repartidores en Liquidación Repartidores.
-- Causa real: Lightdata creó una cuenta de usuario NUEVA para la misma
-- persona (ej. para corregir un typo de usuario) y la cuenta vieja quedó
-- inactiva, pero choferes_roster seguía apuntando a la cuenta vieja -- las
-- entregas de la cuenta nueva no tienen con qué repartidor vincularse y
-- desaparecen de la pantalla. sincronizar_lightdata.py detecta este caso
-- a propósito y lo deja para revisión manual (ver vincular_choferes(), "o
-- hay homónimos... o el nombre ya está tomado") en vez de reasignar solo.
-- Confirmado con el usuario cuál cuenta es la vigente para cada caso.
update choferes_roster set lightdata_id = 678  where id = 79;  -- Kevin Vargas: era 1436 ('kavinvargas', typo, inactiva)
update choferes_roster set lightdata_id = 1530 where id = 894; -- Nicolas LLANES: era 1527 (inactiva)
update choferes_roster set lightdata_id = 1531 where id = 895; -- Sergio Vignola: era 1526 (inactiva)
update choferes_roster set lightdata_id = 1342 where id = 18;  -- Carlos Moreno: estaba vinculado por error a 'Carlos Morel' (1268)

-- Kirwin Alizo (lightdata_id 50) nunca tuvo fila en el roster -- el script
-- de sincronización lo salta a propósito porque Lightdata lo marca
-- "bloqueado" hoy, pero tiene 344 envíos reales entregados desde noviembre
-- que necesitan liquidarse. Mismo patrón que usa sincronizar_lightdata.py
-- para altas automáticas: pendiente_completar=true para que se termine de
-- cargar vehículo/zona/turno en el ABM.
insert into choferes_roster (nombre, lightdata_id, pendiente_completar, activo)
values ('Kirwin Alizo', 50, true, true);
