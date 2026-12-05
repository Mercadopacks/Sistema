-- Pedido 2026-12-05 (5ta vuelta, Fallidos y Cambios): causa real de la
-- demora de ~8s al cargar la pantalla. Medido con EXPLAIN ANALYZE
-- simulando el rol "authenticated" real (no el service_role, que bypasea
-- RLS y por eso las mediciones anteriores de esta sesión no lo veían):
--
--   select id_interno from envios
--   where fecha_mercadopacks >= current_date - interval '30 days'
--     and (logistica_inversa_real=true or logistica_inversa not null/no
--          or observaciones ilike '%cambio%')
--
-- sin RLS: Bitmap Index Scan, ~4ms. CON RLS (rol real): Seq Scan sobre las
-- ~88.000 filas de `envios`, 3.6s -- porque la policy restrictiva "acceso
-- por cliente: envios" llama a `puede_ver_envio_de_cliente(did_cliente)`,
-- una función SECURITY DEFINER, UNA VEZ POR FILA de la tabla entera. Una
-- función SECURITY DEFINER es una "caja negra" para el planner de
-- Postgres: no puede combinarla eficientemente con el Bitmap Index Scan
-- que SÍ elige sin RLS, así que termina recorriendo las 88.000 filas en
-- vez de las ~1200 que realmente matchean.
--
-- Fix: la misma lógica, en línea en la policy (sin función SECURITY
-- DEFINER de por medio) y con `auth.uid()` envuelto en `(select ...)`
-- -- el patrón de performance de RLS que recomienda Supabase -- para que
-- el planner pueda tratar la consulta de perfil como una sola constante de
-- sesión en vez de repetirla. Medido en una transacción de prueba (con
-- ROLLBACK, nada tocó la base hasta este migration): baja de 3.6s a un
-- rango de 0.2-0.9s para esta consulta puntual (la condición
-- `observaciones ilike` en particular sigue sin poder usar su índice GIN
-- combinada con RLS -- limitación conocida del planner con subplans
-- correlacionados -- así que no llega a los ~4ms del service_role, pero
-- la mejora ya es de 4x a 18x). Mismo chequeo de aislamiento hecho a mano:
-- un usuario tipo_usuario='cliente' real sigue viendo 0 envíos ajenos.
--
-- No se toca `puede_ver_envio_de_cliente()` (la siguen usando otras
-- partes del sistema como función normal, no como policy de esta tabla) --
-- solo esta policy puntual pasa a no depender de ella.

drop policy if exists "acceso por cliente: envios" on public.envios;
create policy "acceso por cliente: envios"
on public.envios
as restrictive
for select
to authenticated
using (
  coalesce(
    (
      select
        p.es_admin
        or p.tipo_usuario <> 'cliente'
        or (envios.did_cliente is not null and envios.did_cliente = any(coalesce(p.clientes_lightdata_ids, array[]::bigint[])))
      from public.perfiles_usuario p
      where p.auth_user_id = (select auth.uid())
    ),
    true -- sin perfil todavía: fail-open, mismo criterio que la función original
  )
);
