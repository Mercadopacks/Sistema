-- Reconciliador de envíos viejos por Excel (reemplaza backfill_fecha_
-- estado_viejos.py): RPC chico y exclusivo para actualizar SOLO estado +
-- fecha_estado en lote.
--
-- Por qué NO se reutiliza actualizar_envio_lightdata_historico_lote (el
-- RPC existente que usa backfill_fecha_estado_viejos.py): esa función
-- NO protege logistica_inversa_real con coalesce (sí lo hace con
-- chofer_lightdata_id, estado y fecha_estado) -- `logistica_inversa_real
-- = x.logistica_inversa_real` pisa con NULL cualquier fila cuyo payload
-- no incluya ese campo. El nuevo reconciliador (ver
-- scripts/ingesta_lightdata/reconciliar_estado_fecha_estado.py) arma su
-- lote a partir del Excel masivo de LightData, que NO trae
-- logistica_inversa_real (ver docstring de vincular_choferes_envios.py)
-- -- reusar el RPC existente hubiera borrado ese dato para miles de
-- envíos. Este RPC nuevo solo toca las 2 columnas que el Excel sí
-- resuelve de forma confiable (validado contra producción 2026-12-10:
-- "Fecha estado" del Excel coincidió exacto con el historial real de
-- Lightdata).
--
-- El trigger `fn_set_estado_liquidable` (2026-12-08c) ya corre en
-- cualquier UPDATE de `envios` sin importar qué proceso lo dispare, así
-- que `estado_liquidable`/`fecha_estado_liquidable` se recalculan solos
-- -- este RPC no necesita tocarlos.
--
-- CÓMO REVERTIR: `drop function public.actualizar_estado_fecha_estado_lote(jsonb);`

create or replace function public.actualizar_estado_fecha_estado_lote(filas jsonb)
returns void
language sql
as $$
  update public.envios e set
    estado = x.estado,
    fecha_estado = x.fecha_estado
  from jsonb_to_recordset(filas) as x(
    id_interno text, estado text, fecha_estado timestamptz
  )
  where e.id_interno = x.id_interno;
$$;

revoke execute on function public.actualizar_estado_fecha_estado_lote(jsonb) from public;
grant execute on function public.actualizar_estado_fecha_estado_lote(jsonb) to service_role;
