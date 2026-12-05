-- Bug real 2026-12-04: importar_picking_diario.py e
-- importar_picking_historico.py guardaban la hora ART de la planilla/Excel
-- como datetime NAIVE (sin zona horaria) directo en `creado_en`
-- (timestamptz) -- Postgres la interpretaba con el TimeZone de la sesión
-- (UTC), no ART, así que cada fila importada por esos dos scripts quedó 3
-- horas ADELANTADA en UTC (al mostrarla de vuelta en ART, aparece 3 horas
-- ANTES de la hora real: un escaneo de las 8:00 ART se guardó como si
-- fuera las 8:00 UTC = 5:00 ART). Ya corregidos ambos scripts para
-- adelante (adjuntan tzinfo ART antes de insertar).
--
-- Esta es la corrección retroactiva de lo ya importado. Confirmado con
-- consultas de auditoría (ver conversación) que las filas id=1 a 4 son las
-- ÚNICAS que vinieron del escaneo en vivo de la app (creado_en correcto,
-- usa el reloj real vía `new Date().toISOString()`) -- quedan excluidas a
-- propósito para no correrlas de nuevo por error. Todo el resto (id >= 5,
-- 14.394 filas) vino de alguno de los dos scripts de importación.
update public.picking_tamanos
set creado_en = creado_en + interval '3 hours'
where id >= 5;
