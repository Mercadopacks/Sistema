-- Fallidos y Cambios: día de gracia + reapertura de casos cerrados que
-- vuelven a fallar.
--
-- Pedido real del usuario (2026-12-10): un paquete que falla, se recibe
-- en planta (cierra el caso) y se reasigna a OTRO repartidor para un
-- nuevo intento genera un reclamo "pedírselo al repartidor" apenas
-- Lightdata actualiza el estado -- a veces literalmente mientras el
-- repartidor está cargando el pallet para recién salir, sin haber
-- intentado la entrega todavía. Caso real confirmado: tracking
-- "19913022126" (id_interno 1302184, cerrado 05/12) reaparece con un
-- id_interno NUEVO (1320304, "En planta de procesamiento") el 10/12,
-- antes de cualquier intento real.
--
-- Fix 1 — Día de gracia: un pendiente con antigüedad 0 (mismo día ART
-- que `fecha_mercadopacks`, el MISMO campo que ya usa el badge de
-- antigüedad Pedir/Prioridad/Revisar) no genera reclamo todavía -- el
-- repartidor tiene el resto del día para entregarlo o devolverlo.
-- Importante: se usa `fecha_mercadopacks` (NO `fecha_estado`) a
-- propósito -- `fecha_estado` se resetea con cada cambio de estado de
-- Lightdata, y usarla para el día de gracia escondería PARA SIEMPRE un
-- envío que falla día tras día (el usuario detectó este riesgo:
-- "mañana no se entrega... cae en día de gracia de nuevo"). Como
-- `fecha_mercadopacks` no se mueve con cada cambio de estado, el día de
-- gracia se aplica UNA sola vez por envío (su primer día), nunca se
-- repite.
--
-- Fix 2 — Reapertura: si Lightdata reutiliza el MISMO id_interno (no se
-- pudo descartar que pase, aunque los casos reales encontrados siempre
-- generaron un id_interno nuevo) y ese envío vuelve a fallar DESPUÉS de
-- haber sido cerrado acá, hay que poder detectarlo -- si no, quedaría
-- oculto para siempre (el cierre nunca se revisa de nuevo). Señal: si
-- `envios.fecha_estado` es POSTERIOR a `fallidos_seguimiento.fecha_cierre`
-- del caso ya cerrado, es una falla nueva real y el caso debe volver a
-- tratarse como pendiente (la lógica vive en el JS, acá solo se agregan
-- las columnas que necesita: `fecha_estado` en candidatos y
-- `fecha_cierre` en el modo rápido de seguimiento, que antes no la
-- traía).
--
-- QUÉ MODIFICA: reemplaza la función fallidos_pantalla_datos (mismos 5
-- parámetros, ningún cambio de firma) -- agrega 2 columnas a las
-- consultas existentes. No toca tablas.
-- CÓMO REVERTIR: recrear la versión anterior desde
-- 2026-12-10b_fix_fallidos_lazy_cerrados_seguimiento.sql.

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
      select id, id_interno, duplicado, estatus, fecha_cierre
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
