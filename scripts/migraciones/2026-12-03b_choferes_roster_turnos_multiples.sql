-- Pedido 2026-12-03: un repartidor puede tener más de un turno (ej. uno a
-- la mañana y otro a la tarde), y antes choferes_roster.turno solo
-- guardaba UN valor por repartidor — al cargar Asistencia (manual o
-- "Cargar repartidores de mañana") nunca podía aparecer la misma persona
-- dos veces, aunque trabaje en dos turnos distintos.
--
-- Se resuelve igual que ya se resolvió "Localidades" en esta misma tabla:
-- en vez de una columna `time` única, pasa a ser texto con los turnos
-- separados por coma ("08:00, 15:00"), editable con el mismo multiselect
-- genérico (ver abrirFormularioChofer() en js/admin/choferes.js). El
-- lado que consume esto (turnosDeChofer(), js/pantallas/asistencia.js)
-- separa esa lista y genera UNA fila de asistencia_diaria por cada turno
-- — la restricción de asistencia_diaria sigue siendo por fecha+nombre+
-- turno (no cambia), así que cada turno de un mismo repartidor ya queda
-- como una fila independiente, confirmable por separado.
alter table public.choferes_roster add column turnos text;
update public.choferes_roster set turnos = to_char(turno, 'HH24:MI') where turno is not null;
alter table public.choferes_roster drop column turno;
