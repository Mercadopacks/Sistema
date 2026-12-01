-- Bug real 2026-11-28/29/30: `envios.fecha_estado` (la fecha que
-- Liquidación Clientes usa para decidir en qué semana cae un envío) solo
-- se graba UNA VEZ, el día que `descargar_lightdata.py` trae ese envío por
-- primera vez (filtra por "Fecha MercadoPacks" = hoy, nunca vuelve a
-- revisar días viejos). El refresco en vivo de cada 10 min
-- (`vincular_choferes_envios.py`, RANGO_DIAS_LIVE=3 días, misma fecha de
-- referencia) SÍ actualiza el texto de `estado` dentro de esa ventana de 3
-- días, pero **nunca toca `fecha_estado`** (ver `actualizar_envio_lightdata_
-- vivo_lote` más abajo, sin esa columna). Resultado: un envío que tarda más
-- de 3 días en resolverse (entra al depósito un día, se entrega mucho
-- después) sale de la ventana antes de resolverse y queda con
-- `fecha_estado` congelada en una fecha vieja (la de cuando todavía estaba
-- "En planta"/"En camino"/etc.), aunque el texto del estado sí diga
-- "Entregado" más tarde.
--
-- Medido contra producción (comparación en vivo contra Lightdata, período
-- 16→22 nov): 75 de 134 clientes con al menos un envío mal fechado por
-- esto, 163 envíos contados de más y 413 contados de menos, EN UNA SOLA
-- SEMANA. Afecta a Liquidación Clientes (y a cualquier pantalla que filtre
-- por fecha_estado) en los dos sentidos.
--
-- Esta migración agrega la RPC que usa el nuevo
-- `scripts/ingesta_lightdata/backfill_fecha_estado_viejos.py` -- a
-- diferencia de `actualizar_envio_lightdata_vivo_lote` (que NO se toca,
-- sigue igual para no arriesgar el pipeline de cada 10 min), esta nueva
-- función SÍ actualiza `fecha_estado`, con el valor real que trae el
-- `historial` del endpoint de detalle de Lightdata (`modules/envios/alta/
-- controlador.php?operador=get&did=<id>`) para el estado ACTUAL del envío
-- -- no una fecha inventada ni una copia de un valor viejo.
--
-- Mismo criterio de seguridad que `actualizar_envio_lightdata_vivo_lote`:
-- la llama un script de backend con SUPABASE_SERVICE_ROLE_KEY (bypassea
-- RLS), nunca el navegador -- no necesita `security definer` ni grant a
-- `authenticated` (ver [[feedback_security_definer_create_or_replace]],
-- esa ley aplica a RPCs que SÍ invoca el navegador, no es el caso acá).

create or replace function public.actualizar_envio_lightdata_historico_lote(filas jsonb)
returns void
language sql
as $$
  update public.envios e set
    chofer_lightdata_id = coalesce(x.chofer_lightdata_id, e.chofer_lightdata_id),
    logistica_inversa_real = x.logistica_inversa_real,
    estado = coalesce(x.estado, e.estado),
    estado_ml = x.estado_ml,
    did_cliente = x.did_cliente,
    fecha_estado = coalesce(x.fecha_estado, e.fecha_estado)
  from jsonb_to_recordset(filas) as x(
    id_interno text, chofer_lightdata_id integer, logistica_inversa_real boolean,
    estado text, estado_ml text, did_cliente integer, fecha_estado timestamptz
  )
  where e.id_interno = x.id_interno;
$$;
grant execute on function public.actualizar_envio_lightdata_historico_lote(jsonb) to service_role;
