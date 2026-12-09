-- Pedido 2026-12-09 (seguimiento perf): "al entrar a una liquidacion en
-- detalle tarda unos 5 segundos" -- la causa NO era detalle_liquidacion_
-- cliente() en sí (ya corre en ~280ms para Mix Store, ~4000 filas, tras
-- 2026-12-09c_perf_liquidacion_clientes.sql), sino que el frontend la
-- llama con rpcTodasLasFilas() (js/core/supabase.js), que pagina de a
-- 1000 filas con sb.rpc(...).range(desde, desde+999) porque PostgREST
-- trunca RPCs de muchas filas (db-max-rows). Cada página NO reutiliza
-- trabajo: PostgREST vuelve a ejecutar la función plpgsql ENTERA (los
-- UNION ALL + ORDER BY internos no se pueden materializar parcialmente) y
-- recién al final le aplica el LIMIT/OFFSET de esa página. Un cliente con
-- ~4000 filas = 4-5 vueltas de red, cada una pagando el costo completo de
-- la función de nuevo -- de ahí los ~5s reales en vez de los ~280ms de
-- una sola ejecución.
--
-- Fix: una función envoltorio que agrega el resultado en un único jsonb
-- (1 fila de 1 columna) -- PostgREST ya no trunca por "cantidad de
-- filas" porque devuelve 1 sola fila sin importar cuántos envíos tenga
-- adentro el array. Una sola llamada HTTP, un solo cómputo. No duplica el
-- guard de permisos: detalle_liquidacion_cliente() ya es SECURITY
-- DEFINER y hace raise exception si puede_ver_envio_de_cliente() da
-- false, así que esta envoltorio (SECURITY INVOKER, sin tocar tablas
-- directamente) hereda esa protección sin repetirla.
create or replace function public.detalle_liquidacion_cliente_json(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
returns jsonb
language sql
stable
as $function$
  select coalesce(jsonb_agg(t), '[]'::jsonb)
  from public.detalle_liquidacion_cliente(p_did_cliente, p_fecha_inicio, p_fecha_fin) t;
$function$;

grant execute on function public.detalle_liquidacion_cliente_json(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
