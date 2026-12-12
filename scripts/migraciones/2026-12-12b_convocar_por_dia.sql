-- Bug real 2026-12-12 (reportado por el usuario, confirmado): "Convocar"
-- se agregó en 2026-12-09_choferes_roster_turno_y_convocar.sql con la
-- intención explícita de que fuera "exclusivo de Asistencia" porque "la
-- convocatoria cambia día a día" (ver comentario de esa migración) --
-- pero la columna se terminó agregando a `choferes_roster` (un dato DEL
-- REPARTIDOR, persistente) en vez de a `asistencia_diaria` (un dato DEL
-- DÍA). Resultado real: destildar "Convocar" en la fila de HOY de un
-- repartidor también lo dejaba destildado para CUALQUIER otro día (ayer,
-- mañana, lo que sea) -- exactamente lo contrario de la intención
-- original, y de cómo se comporta el resto de las columnas de esta
-- pantalla (asiste_soporte, pallet_listo_deposito, etc.), que sí son por
-- fila/día.
--
-- Se mueve `convocar` a `asistencia_diaria`, default true -- un día nuevo
-- siempre arranca con todos convocados, y de ahí se destilda a mano
-- repartidor por repartidor PARA ESE DÍA nada más (igual que el resto de
-- los checks de esta pantalla). `choferes_roster.convocar` queda
-- eliminada (dead code -- ver js/pantallas/asistencia.js y
-- js/admin/choferes.js, actualizados en el mismo commit).
--
-- Nota: para fechas YA cargadas antes de esta migración (incluido el
-- 12/12 recién cargado), no hay forma de reconstruir qué debería haber
-- sido "convocar" PARA ESE DÍA puntual -- `choferes_roster.convocar` solo
-- guardaba el último valor tocado, sin historial por fecha. Todas esas
-- filas arrancan en true (default de la columna nueva), que es
-- justamente el comportamiento correcto que se esperaba desde el
-- principio.
alter table public.asistencia_diaria
  add column if not exists convocar boolean not null default true;

alter table public.choferes_roster
  drop column if exists convocar;
