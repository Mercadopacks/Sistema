-- Pedido 2026-12-26: "estoy intentando cerrar envíos que están sin
-- repartidor de forma manual y no se cierran, guardo los datos y queda
-- el envío abierto" -- reproducido: en la rama p_incluir_cerrados=false
-- de fallidos_pantalla_datos, v_seguimiento solo traía filas con
-- estatus = 'pendiente'. Un envío sin repartidor que se cierra a mano
-- (ej. "Cancelado", sin chofer que lo pueda resolver solo) sigue
-- matcheando el MISMO candidato en la siguiente carga porque su
-- `estado` en LightData nunca cambia -- pero su fila ya cerrada en
-- fallidos_seguimiento quedaba invisible para el cliente (filtrada por
-- estatus<>'pendiente'), así que `construirFilasDesde()` (fallidos.js)
-- no encontraba ningún "original" y volvía a mostrarlo como pendiente
-- para siempre. Peor: cada intento de cerrarlo de nuevo hacía un
-- INSERT (porque el cliente creía que no existía fila todavía) en vez
-- de un UPDATE -- se confirmaron 51 id_interno con filas duplicadas en
-- producción por este bug (ver limpieza aparte, no forma parte de esta
-- migración de esquema).
--
-- Fix: la rama sin cerrados ahora calcula primero el conjunto de
-- id_interno candidatos (mismo criterio de siempre) y trae TODA su
-- fila de seguimiento sin importar el estatus (además de cualquier otra
-- fila realmente pendiente) -- sigue sin traer el historial completo de
-- cerrados (eso sigue siendo exclusivo de p_incluir_cerrados=true), solo
-- lo necesario para que un candidato ya cerrado no vuelva a aparecer
-- como abierto.
--
-- QUÉ MODIFICA: reemplaza la función fallidos_pantalla_datos (mismos 5
-- parámetros, sin cambios de firma). No toca tablas.
-- CÓMO REVERTIR: recrear la versión anterior desde
-- 2026-12-23_fallidos_estancado_en_planta.sql.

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
          or (
            e.estado = 'En planta de procesamiento' and e.chofer_lightdata_id is not null
            and (p_desde is null or e.fecha_mercadopacks >= p_desde)
            and (p_hasta is null or e.fecha_mercadopacks < p_hasta)
          )
          or e.id_interno = any(v_seg_ids)
      )
    ) t;
  else
    -- Bug real 2026-12-26 (ver cabecera): se recalcula v_seg_ids como el
    -- conjunto de id_interno candidato (mismo criterio de siempre, sin
    -- la condición "or e.id_interno = any(v_seg_ids)" que solo aplica
    -- cuando se pide el historial completo de cerrados) para poder traer
    -- su seguimiento aunque ya esté cerrado.
    select coalesce(array_agg(e.id_interno), array[]::text[])
    into v_seg_ids
    from envios e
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
        or (
          e.estado = 'En planta de procesamiento' and e.chofer_lightdata_id is not null
          and (p_desde is null or e.fecha_mercadopacks >= p_desde)
          and (p_hasta is null or e.fecha_mercadopacks < p_hasta)
        )
    );

    select coalesce(json_agg(row_to_json(t)), '[]') into v_seguimiento
    from (
      select id, id_interno, duplicado, estatus
      from fallidos_seguimiento
      where (estatus = 'pendiente' or id_interno = any(v_seg_ids))
        and (p_desde_seg is null or created_at >= p_desde_seg::timestamptz)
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
      where e.id_interno = any(v_seg_ids)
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

notify pgrst, 'reload schema';
