-- Fix de raíz 2026-12-09: una vez que un envío llega a un estado final
-- (Entregado/Entregado 2da visita/Devuelto al cliente/...), NINGÚN
-- proceso lo vuelve a revisar nunca más contra el historial real de
-- Lightdata -- ni el trigger de congelado (`fn_set_estado_liquidable`,
-- a propósito, ver 2026-12-08c) ni `backfill_fecha_estado_viejos.py`
-- (`obtener_candidatos()` excluye de candidatos a `estado` final).
--
-- Encontrado investigando una diferencia real de conteo de envíos
-- liquidados para Mix Store (did_cliente=73): varios envíos quedaron con
-- `fecha_estado_liquidable` congelada en una fecha que NUNCA ocurrió según
-- el historial real de Lightdata (ej. id_interno 1300887/tracking
-- 48720368444: nosotros congelado 06/12 02:07, Lightdata muestra
-- "Entregado" una sola vez, el 07/12 11:23 -- confirmado visualmente por
-- el usuario contra la pantalla de Lightdata). La causa concreta de por
-- qué `obtener_fecha_estado_real()` trajo esa fecha mal la primera vez
-- sigue sin determinarse -- este fix cierra el hueco de COBERTURA (que
-- nunca se vuelva a mirar), no esa causa puntual.
--
-- QUÉ MODIFICA:
-- 1. Columna nueva `envios.fecha_estado_liquidable_verificada` (boolean,
--    default false, aditiva) -- igual filosofía que la "franja de borde"
--    que ya tiene `backfill_fecha_estado_viejos.py`: cada envío se
--    re-verifica UNA SOLA VEZ en su vida contra el historial real, nunca
--    en loop infinito.
-- 2. RPC nuevo `public.reverificar_fecha_estado_liquidable_lote(filas
--    jsonb)`: a diferencia de `actualizar_envio_lightdata_historico_lote`
--    (que deja a `fn_set_estado_liquidable` decidir si congela), este
--    pisa `estado_liquidable`/`fecha_estado_liquidable` EXPLÍCITAMENTE --
--    pero solo cuando el `estado` actual en nuestra base sigue siendo el
--    MISMO valor final que ya teníamos (`where upper(e.estado) =
--    upper(x.estado_actual_esperado)`): nunca re-congela ni pisa un
--    envío que mientras tanto pasó a otra cosa (ej. "Devuelto al
--    cliente") -- ese caso lo sigue protegiendo el trigger como
--    siempre, intacto.
--
-- CÓMO REVERTIR: `drop function public.reverificar_fecha_estado_
-- liquidable_lote(jsonb); alter table envios drop column fecha_estado_
-- liquidable_verificada;`

alter table public.envios
  add column if not exists fecha_estado_liquidable_verificada boolean not null default false;

create or replace function public.reverificar_fecha_estado_liquidable_lote(filas jsonb)
returns void
language sql
security definer
set search_path to 'public'
as $$
  update public.envios e set
    fecha_estado = coalesce(x.fecha_estado, e.fecha_estado),
    estado_liquidable = case
      when upper(e.estado) = upper(x.estado_actual_esperado) and x.fecha_estado is not null
        then e.estado
      else e.estado_liquidable
    end,
    fecha_estado_liquidable = case
      when upper(e.estado) = upper(x.estado_actual_esperado) and x.fecha_estado is not null
        then x.fecha_estado
      else e.fecha_estado_liquidable
    end,
    fecha_estado_liquidable_verificada = true
  from jsonb_to_recordset(filas) as x(
    id_interno text, estado_actual_esperado text, fecha_estado timestamptz
  )
  where e.id_interno = x.id_interno;
$$;

revoke execute on function public.reverificar_fecha_estado_liquidable_lote(jsonb) from public;
grant execute on function public.reverificar_fecha_estado_liquidable_lote(jsonb) to service_role;
