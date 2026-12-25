-- Pedido 2026-12-21: bug real reportado por el usuario (Fallidos y Cambios)
-- -- tracking 48810847424 (estado real en Lightdata "Devuelto al cliente",
-- hace 6 días) seguía mostrando como chofer asignado a "REPROGRAMAR
-- REPROGRAMAR" en nuestro sistema, y Lightdata lo tenía DESASIGNADO desde
-- el 15/12; tracking 48693581006 mostraba "Depósito Depósito" aunque
-- Lightdata lo tenía desasignado desde el día anterior. Causa: cuando
-- Lightdata reporta `didcadete` vacío/0 (chofer desasignado), los 2
-- scripts que alimentan estas 2 RPCs (`vincular_choferes_envios.py`,
-- `backfill_estado_fallidos_viejos.py`) directamente NO mandaban la
-- columna `chofer_lightdata_id` en el payload (en vez de mandarla en
-- null/0) -- y estas RPCs usaban `coalesce(x.chofer_lightdata_id,
-- e.chofer_lightdata_id)`, que trata "no vino en el payload" igual que
-- "vino explícitamente en null" -- así que una vez asignado un chofer acá,
-- JAMÁS se podía volver a limpiar, solo reemplazar por una asignación
-- nueva.
--
-- Fix: se cambia el `coalesce` por un `case` que distingue 3 casos:
--   1) el caller no mandó la columna (NULL real) -> se mantiene el valor
--      viejo (mismo comportamiento de antes, para los otros 2 callers de
--      esta RPC -- `backfill_fecha_estado_retroactivo.py` y
--      `backfill_fecha_estado_viejos.py` -- que nunca tocan este campo).
--   2) el caller manda 0 (sentinel: "Lightdata dice que está desasignado",
--      ver script Python) -> se limpia a NULL.
--   3) cualquier otro valor -> se asigna tal cual (igual que antes).
-- 0 nunca fue un lightdata_id real (verificado: min(lightdata_id)=3 en
-- choferes_roster, 0 filas con chofer_lightdata_id=0 en envios), así que
-- es un sentinel seguro.

create or replace function public.actualizar_envio_lightdata_vivo_lote(filas jsonb)
returns void
language sql
as $$
  update public.envios e set
    chofer_lightdata_id = case
      when x.chofer_lightdata_id is null then e.chofer_lightdata_id
      when x.chofer_lightdata_id = 0 then null
      else x.chofer_lightdata_id
    end,
    logistica_inversa_real = x.logistica_inversa_real,
    estado = coalesce(x.estado, e.estado),
    estado_ml = x.estado_ml,
    did_cliente = x.did_cliente
  from jsonb_to_recordset(filas) as x(
    id_interno text, chofer_lightdata_id integer, logistica_inversa_real boolean,
    estado text, estado_ml text, did_cliente integer
  )
  where e.id_interno = x.id_interno;
$$;

create or replace function public.actualizar_envio_lightdata_historico_lote(filas jsonb)
returns void
language sql
as $$
  update public.envios e set
    chofer_lightdata_id = case
      when x.chofer_lightdata_id is null then e.chofer_lightdata_id
      when x.chofer_lightdata_id = 0 then null
      else x.chofer_lightdata_id
    end,
    logistica_inversa_real = x.logistica_inversa_real,
    estado = coalesce(x.estado, e.estado),
    estado_ml = x.estado_ml,
    did_cliente = x.did_cliente,
    fecha_estado = coalesce(x.fecha_estado, e.fecha_estado),
    fecha_estado_pendiente_verificar = coalesce(x.fecha_estado_pendiente_verificar, e.fecha_estado_pendiente_verificar)
  from jsonb_to_recordset(filas) as x(
    id_interno text, chofer_lightdata_id integer, logistica_inversa_real boolean,
    estado text, estado_ml text, did_cliente integer, fecha_estado timestamptz,
    fecha_estado_pendiente_verificar boolean
  )
  where e.id_interno = x.id_interno;
$$;

notify pgrst, 'reload schema';
