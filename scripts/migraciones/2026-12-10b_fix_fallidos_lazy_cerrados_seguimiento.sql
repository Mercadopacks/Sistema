-- Hotfix de la optimización "carga lazy de cerrados"
-- (2026-12-11c_rpc_fallidos_lazy_cerrados.sql).
--
-- Bug real reportado por el usuario (2026-12-10): "me empezaron a
-- aparecer muchos repartidores con pendientes de más de 20 días" para
-- casos que ya se habían cerrado desde el viernes 04/12.
--
-- Causa raíz: un envío puede seguir matcheando el criterio de
-- fallido/cambio por su `envios.estado` (Lightdata no cambia ese estado
-- cuando se cierra el caso ACÁ, en `fallidos_seguimiento`) incluso
-- después de cerrado. En el modo rápido (`p_incluir_cerrados = false`,
-- el default), la consulta de seguimiento filtraba `estatus =
-- 'pendiente'` -- entonces esos cierres quedaban invisibles para el JS,
-- que al no encontrar seguimiento para ese id_interno lo trataba de
-- nuevo como pendiente (`estatus: "pendiente"` por default en
-- construirFilas(), ver js/pantallas/fallidos.js). Verificado contra
-- producción: 1081 casos cerrados entre el 21/11 y el 07/12 reaparecían
-- así en los últimos 21 días.
--
-- Fix: en modo rápido se sigue cargando TODO el seguimiento de la
-- ventana (cerrado incluido, con columnas mínimas) -- solo se siguen
-- salteando los "faltantes" de `candidatos` (envíos que YA NO matchean
-- el estado/logística actual y solo aparecían por tener seguimiento;
-- esos si pueden excluirse sin reintroducir el bug, porque si no están
-- en `candidatos` nunca se construye una fila para ellos).
--
-- QUÉ MODIFICA: reemplaza la función fallidos_pantalla_datos (mismos 5
-- parámetros, ningún cambio de firma). No toca tablas.
-- CÓMO REVERTIR: recrear la versión con el bug desde
-- 2026-12-11c_rpc_fallidos_lazy_cerrados.sql (NO recomendado).

create or replace function public.fallidos_pantalla_datos(
  p_desde timestamptz default null,
  p_hasta timestamptz default null,
  p_desde_seg text default null,
  p_hasta_seg text default null,
  p_incluir_cerrados boolean default false
)
returns json
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_estados text[];
  v_seg_ids text[];
  v_mapeo json;
  v_umbrales json;
  v_nombres json;
  v_candidatos json;
  v_seguimiento json;
  v_cerrados_count integer;
begin
  if not tiene_permiso_vista('fallidos') then
    raise exception 'Sin permiso para acceder a Fallidos y Cambios';
  end if;

  select array_agg(estado) into v_estados from parametros_fallidos_mapeo;

  select coalesce(json_agg(json_build_object('estado', estado, 'tipo', tipo, 'destino', destino)), '[]')
  into v_mapeo from parametros_fallidos_mapeo;

  select coalesce(json_agg(json_build_object('clave', clave, 'valor_dias', valor_dias)), '[]')
  into v_umbrales from parametros_alertas_fallidos;

  select coalesce(json_agg(json_build_object('nombre', nombre, 'lightdata_id', lightdata_id)), '[]')
  into v_nombres from choferes_roster where lightdata_id is not null;

  select count(*) into v_cerrados_count
  from fallidos_seguimiento
  where estatus <> 'pendiente'
    and (p_desde_seg is null or created_at >= p_desde_seg::timestamptz)
    and (p_hasta_seg is null or created_at < p_hasta_seg::timestamptz);

  if p_incluir_cerrados then
    select coalesce(json_agg(row_to_json(t)), '[]') into v_seguimiento
    from (
      select id, id_interno, duplicado, estatus, fecha_cierre,
             motivo_cierre, precio_descuento, observaciones, created_at
      from fallidos_seguimiento
      where (p_desde_seg is null or created_at >= p_desde_seg::timestamptz)
        and (p_hasta_seg is null or created_at < p_hasta_seg::timestamptz)
    ) t;

    select coalesce(array_agg(distinct id_interno), array[]::text[])
    into v_seg_ids
    from fallidos_seguimiento
    where (p_desde_seg is null or created_at >= p_desde_seg::timestamptz)
      and (p_hasta_seg is null or created_at < p_hasta_seg::timestamptz);

    select coalesce(json_agg(row_to_json(t)), '[]') into v_candidatos
    from (
      select e.id_interno, e.tracking, e.cliente, e.localidad, e.cadete,
             e.chofer_lightdata_id, e.estado, e.fecha_mercadopacks,
             e.logistica_inversa, e.logistica_inversa_real, e.observaciones,
             e.origen, c.direccion
      from envios e
      left join envios_contacto_destinatario c on c.id_interno = e.id_interno
      where (
          (e.estado = any(v_estados)
           and (p_desde is null or e.fecha_mercadopacks >= p_desde)
           and (p_hasta is null or e.fecha_mercadopacks < p_hasta))
          or (
            (e.logistica_inversa_real = true
             or (e.logistica_inversa is not null and e.logistica_inversa not ilike 'no')
             or e.observaciones ilike '%cambio%')
            and (p_desde is null or e.fecha_mercadopacks >= p_desde)
            and (p_hasta is null or e.fecha_mercadopacks < p_hasta)
          )
          or e.id_interno = any(v_seg_ids)
      )
    ) t;
  else
    -- Fix 2026-12-10: traer TODO el seguimiento de la ventana (no solo
    -- 'pendiente') -- ver comentario de cabecera del archivo.
    select coalesce(json_agg(row_to_json(t)), '[]') into v_seguimiento
    from (
      select id, id_interno, duplicado, estatus
      from fallidos_seguimiento
      where (p_desde_seg is null or created_at >= p_desde_seg::timestamptz)
        and (p_hasta_seg is null or created_at < p_hasta_seg::timestamptz)
    ) t;

    select coalesce(json_agg(row_to_json(t)), '[]') into v_candidatos
    from (
      select e.id_interno, e.tracking, e.cliente, e.localidad, e.cadete,
             e.chofer_lightdata_id, e.estado, e.fecha_mercadopacks,
             e.logistica_inversa, e.logistica_inversa_real, e.observaciones,
             e.origen, c.direccion
      from envios e
      left join envios_contacto_destinatario c on c.id_interno = e.id_interno
      where (
          (e.estado = any(v_estados)
           and (p_desde is null or e.fecha_mercadopacks >= p_desde)
           and (p_hasta is null or e.fecha_mercadopacks < p_hasta))
          or (
            (e.logistica_inversa_real = true
             or (e.logistica_inversa is not null and e.logistica_inversa not ilike 'no')
             or e.observaciones ilike '%cambio%')
            and (p_desde is null or e.fecha_mercadopacks >= p_desde)
            and (p_hasta is null or e.fecha_mercadopacks < p_hasta)
          )
      )
    ) t;
  end if;

  return json_build_object(
    'mapeo', v_mapeo,
    'umbrales', v_umbrales,
    'nombres', v_nombres,
    'candidatos', v_candidatos,
    'seguimiento', v_seguimiento,
    'cerrados_count', v_cerrados_count
  );
end;
$$;

revoke execute on function public.fallidos_pantalla_datos(timestamptz, timestamptz, text, text, boolean) from public;
grant execute on function public.fallidos_pantalla_datos(timestamptz, timestamptz, text, text, boolean) to authenticated;

notify pgrst, 'reload schema';
