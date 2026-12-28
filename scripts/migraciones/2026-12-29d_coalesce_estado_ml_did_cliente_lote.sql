-- Pedido 2026-12-29 (backfill_estado_fallidos_viejos.py pasa de consultar
-- el endpoint JSON en vivo -- que trae estado_ml/did_cliente gratis -- a
-- usar el Excel bulk de Lightdata, que NO trae esas 2 columnas. Sin este
-- fix, cada corrida de ese backfill mandaría estado_ml=null/did_cliente=null
-- para cada candidato y el RPC los pisaría a NULL de verdad, borrando lo
-- que el sync en vivo (vincular_choferes_envios.py) ya había cargado bien.
-- Mismo criterio que ya tiene "estado" en esta función (coalesce contra el
-- valor existente): un valor null en la fila entrante significa "no sé
-- este dato, no lo toques", nunca "bórralo".
create or replace function public.actualizar_envio_lightdata_vivo_lote(filas jsonb)
returns void
language sql
as $function$
  update public.envios e set
    chofer_lightdata_id = case
      when x.chofer_lightdata_id is null then e.chofer_lightdata_id
      when x.chofer_lightdata_id = 0 then null
      else x.chofer_lightdata_id
    end,
    logistica_inversa_real = coalesce(x.logistica_inversa_real, e.logistica_inversa_real),
    estado = coalesce(x.estado, e.estado),
    estado_ml = coalesce(x.estado_ml, e.estado_ml),
    did_cliente = coalesce(x.did_cliente, e.did_cliente)
  from jsonb_to_recordset(filas) as x(
    id_interno text, chofer_lightdata_id integer, logistica_inversa_real boolean,
    estado text, estado_ml text, did_cliente integer
  )
  where e.id_interno = x.id_interno;
$function$;
