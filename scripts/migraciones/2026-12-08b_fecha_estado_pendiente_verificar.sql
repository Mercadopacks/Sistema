-- ETAPA 2 (plan Fase 0.2, aprobado 2026-12-07/08), punto 1: columna de
-- reintento para cuando la consulta de historial de Lightdata falla al
-- detectar una transición a estado final -- sin esto, `estado` queda
-- "Entregado" pero `fecha_estado` nunca se vuelve a intentar corregir
-- (confirmado en el código: el candidato de la siguiente corrida excluye
-- cualquier envío ya marcado final en la base).
--
-- QUÉ MODIFICA: 1 columna nueva (aditiva, default false, no rompe ninguna
-- fila existente) + el RPC actualizar_envio_lightdata_historico_lote
-- (agrega el campo al jsonb_to_recordset, mismo patrón coalesce que ya
-- usa para fecha_estado -- un payload que no lo manda no lo toca).
--
-- CÓMO REVERTIR: `alter table envios drop column fecha_estado_pendiente_
-- verificar;` + volver a aplicar la versión anterior del RPC (ver
-- 2026-12-07_historial_precios_cliente_y_congelado_liquidacion.sql para
-- la definición previa, sin este campo).

alter table public.envios
  add column if not exists fecha_estado_pendiente_verificar boolean not null default false;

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
    fecha_estado = coalesce(x.fecha_estado, e.fecha_estado),
    fecha_estado_pendiente_verificar = coalesce(x.fecha_estado_pendiente_verificar, e.fecha_estado_pendiente_verificar)
  from jsonb_to_recordset(filas) as x(
    id_interno text, chofer_lightdata_id integer, logistica_inversa_real boolean,
    estado text, estado_ml text, did_cliente integer, fecha_estado timestamptz,
    fecha_estado_pendiente_verificar boolean
  )
  where e.id_interno = x.id_interno;
$$;

revoke execute on function public.actualizar_envio_lightdata_historico_lote(jsonb) from public;
grant execute on function public.actualizar_envio_lightdata_historico_lote(jsonb) to service_role;
