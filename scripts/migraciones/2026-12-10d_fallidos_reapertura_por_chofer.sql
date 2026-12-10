-- Fallidos y Cambios: reemplaza la señal de reapertura (fecha_estado vs
-- fecha_cierre) por una comparación de repartidor.
--
-- Bug real encontrado (2026-12-10, después de aplicar
-- 2026-12-10c_fallidos_dia_gracia_y_reapertura.sql): la reapertura por
-- fecha_estado volvió a mostrar como pendientes casos de 20-21 días ya
-- cerrados hace semanas, en varios repartidores (Javier Renedo, Brian
-- Eberling, Jorge Diaz, etc. -- "en serio caemos en lo mismo?"). Causa
-- confirmada con datos reales: `envios.fecha_estado` se mueve con
-- CUALQUIER actualización remota de Lightdata, incluidas confirmaciones
-- tardías de algo que ya habíamos resuelto nosotros. Ejemplo real:
-- id_interno 1246235 (Javier Renedo) se recibió en planta el 20/11
-- (fallidos_seguimiento.estatus='recibido_planta', fecha_cierre=20/11),
-- y Lightdata recién actualizó el estado remoto a "Entregado" el 24/11
-- -- la entrega real llegando tarde al sistema, NO una falla nueva. Con
-- fecha_estado(24/11) > fecha_cierre(20/11), la lógica anterior lo
-- marcaba "reabierto" incorrectamente.
--
-- Fix: la reapertura ahora se basa en si el REPARTIDOR asignado cambió
-- entre el cierre y ahora (chofer_lightdata_id_cierre, guardado al
-- cerrar un caso, vs. envios.chofer_lightdata_id actual) -- eso sí es
-- una señal real de "se reasignó y volvió a fallar", pedida
-- explícitamente por el usuario en vez de seguir ajustando fecha_estado.
--
-- QUÉ MODIFICA:
--   1. Agrega fallidos_seguimiento.chofer_lightdata_id_cierre (nullable,
--      se completa desde el JS al cerrar un caso -- ningún backfill
--      histórico: los casos ya cerrados quedan con este campo en null,
--      lo que el JS trata como "no reabrir" -- igual que antes de que
--      existiera reapertura automática).
--   2. Reemplaza fallidos_pantalla_datos (mismos 5 parámetros): agrega
--      chofer_lightdata_id_cierre a las 2 consultas de seguimiento. Ya
--      no se necesita fecha_estado en candidatos (quedó sin uso en el
--      JS) pero se deja -- no rompe nada tenerla.
-- CÓMO REVERTIR: dropear la columna nueva y recrear la versión anterior
-- desde 2026-12-10c_fallidos_dia_gracia_y_reapertura.sql.

alter table public.fallidos_seguimiento
  add column if not exists chofer_lightdata_id_cierre bigint;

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
             chofer_lightdata_id_cierre,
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
             e.fecha_estado, e.logistica_inversa, e.logistica_inversa_real,
             e.observaciones, e.origen, c.direccion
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
    select coalesce(json_agg(row_to_json(t)), '[]') into v_seguimiento
    from (
      select id, id_interno, duplicado, estatus, fecha_cierre,
             chofer_lightdata_id_cierre
      from fallidos_seguimiento
      where (p_desde_seg is null or created_at >= p_desde_seg::timestamptz)
        and (p_hasta_seg is null or created_at < p_hasta_seg::timestamptz)
    ) t;

    select coalesce(json_agg(row_to_json(t)), '[]') into v_candidatos
    from (
      select e.id_interno, e.tracking, e.cliente, e.localidad, e.cadete,
             e.chofer_lightdata_id, e.estado, e.fecha_mercadopacks,
             e.fecha_estado, e.logistica_inversa, e.logistica_inversa_real,
             e.observaciones, e.origen, c.direccion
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
