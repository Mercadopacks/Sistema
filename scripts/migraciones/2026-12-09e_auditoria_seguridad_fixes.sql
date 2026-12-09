-- Auditoría de seguridad 2026-12-09 (pedido: "Entorno de test local y
-- pruebas automáticas.md" -- priorizando seguridad ante la falta de
-- espacio en disco para armar el entorno de test completo).
--
-- Hallazgo 1: puede_ver_envio_de_cliente() es SECURITY DEFINER pero,
-- a diferencia de las otras 10 funciones SECURITY DEFINER del proyecto
-- (todas con `SET search_path`), a esta le faltaba fijarlo -- mismo
-- riesgo de "search_path hijacking" que la ley del proyecto
-- (feedback_security_definer_create_or_replace) ya cubre para otras
-- funciones. El cuerpo ya calificaba todo con esquema (public./auth.),
-- así que el riesgo práctico era bajo, pero se corrige para quedar
-- consistente con el resto y no depender de eso.
create or replace function public.puede_ver_envio_de_cliente(p_did_cliente bigint)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce(
    (
      select
        p.es_admin
        or p.tipo_usuario <> 'cliente'
        or (p_did_cliente is not null and p_did_cliente = any(coalesce(p.clientes_lightdata_ids, array[]::bigint[])))
      from public.perfiles_usuario p
      where p.auth_user_id = auth.uid()
    ),
    true -- sin perfil todavía: fail-open, mismo criterio que tiene_permiso_vista()
  );
$function$;

grant execute on function public.puede_ver_envio_de_cliente(bigint) to authenticated;

-- Hallazgo 2: ~24 tablas tenían grants de TRUNCATE/REFERENCES/TRIGGER/
-- MAINTAIN para 'anon' (visitante sin login) -- resabio de privilegios
-- por defecto de Postgres al crear la tabla, nunca usados a propósito
-- (anon NO tiene SELECT/INSERT/UPDATE/DELETE en ninguna, así que hoy no
-- se puede leer/escribir dato real por ahí, y PostgREST no expone
-- TRUNCATE por su API REST -- el riesgo práctico hoy es bajo). Se
-- revocan igual por buena práctica (principio de mínimo privilegio): si
-- en el futuro cambia el mecanismo de acceso a la base, que 'anon' no
-- tenga privilegios de más esperando ahí.
revoke truncate, references, trigger, maintain on table
  public.choferes_roster_turno,
  public.clientes_colectas,
  public.clientes_relaciones,
  public.envios_contacto_destinatario,
  public.lightdata_clientes,
  public.lightdata_cuentas,
  public.liquidacion_cliente_detalle,
  public.liquidacion_cliente_detalle_envio,
  public.liquidacion_cliente_pago,
  public.liquidacion_extras_clientes,
  public.liquidacion_extras_repartidores,
  public.liquidaciones_clientes,
  public.liquidaciones_clientes_historial_estado,
  public.parametros_cordones,
  public.parametros_localidad_cps,
  public.parametros_sectores,
  public.parametros_tamanos_paquete,
  public.parametros_tipos_extra,
  public.parametros_vistas,
  public.picking_tamanos,
  public.precios_cliente,
  public.precios_cliente_envio,
  public.precios_cliente_flete,
  public.remito_detalle,
  public.remitos
from anon;

notify pgrst, 'reload schema';
