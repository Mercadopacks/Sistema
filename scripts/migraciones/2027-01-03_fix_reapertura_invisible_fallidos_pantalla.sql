-- Pedido 2026-12-30 (reporte real del usuario, tracking 22424 / id_interno
-- 1363460): un caso ya CERRADO en fallidos_seguimiento puede reabrirse de
-- verdad (el envío vuelve a tener un chofer distinto al que lo cerró -- ver
-- la lógica "reabierto" en js/pantallas/fallidos.js, construirFilasDesde),
-- pero fallidos_pantalla_datos() -- la ÚNICA fuente de datos de "Todos" Y
-- "Por repartidor" -- nunca se lo entrega al cliente para que esa lógica
-- corra: el candidato se decide SOLO por el `estado` crudo actual del
-- envío (mapeo/logística inversa/estancado en planta). Si ese envío ya
-- avanzó a un estado que no dispara ningún criterio (ej. "Entregado 2DA
-- visita", no está en parametros_fallidos_mapeo), el id_interno nunca
-- vuelve a aparecer en v_seg_ids -- ni en v_candidatos ni en v_seguimiento
-- -- así que la reapertura queda invisible PARA SIEMPRE en "Todos"/"Por
-- repartidor", aunque SÍ aparezca en la búsqueda global (fallidos_buscar,
-- que no filtra por estado en absoluto -- por eso el usuario lo veía en
-- "Por Envíos" pero nunca en "Por repartidor").
--
-- Medido en producción: 32 casos reales en esta misma situación ahora
-- mismo, no es un caso aislado.
--
-- Fix: la rama por defecto (p_incluir_cerrados = false) suma a v_seg_ids
-- cualquier envío que tenga AL MENOS UN registro en fallidos_seguimiento,
-- sin importar su `estado` actual -- mismo criterio que ya usa la rama
-- `p_incluir_cerrados = true` (línea `or e.id_interno = any(v_seg_ids)`,
-- ahí construido con su propio v_seg_ids). Esto no cambia qué casos NUEVOS
-- se detectan (sigue siendo por estado/logística inversa/estancado); solo
-- evita que un caso YA EN SEGUIMIENTO desaparezca de la pantalla cuando su
-- estado deja de calzar con los criterios de alta.
--
-- CÓMO REVERTIR: quitar la cláusula `or e.id_interno in (select id_interno
-- from fallidos_seguimiento)` del `where` que arma v_seg_ids en la rama
-- `else` (la que corresponde a p_incluir_cerrados = false).

create or replace function public.fallidos_pantalla_datos(p_desde timestamp with time zone default null, p_hasta timestamp with time zone default null, p_desde_seg text default null, p_hasta_seg text default null, p_incluir_cerrados boolean default false)
 returns json
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_estados text[];
  v_seg_ids text[];
  v_mapeo json;
  v_umbrales json;
  v_nombres json;
  v_nombres_lightdata json;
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

  select coalesce(json_agg(json_build_object('nombre', trim(nombre || ' ' || apellido), 'lightdata_id', lightdata_id)), '[]')
  into v_nombres_lightdata from lightdata_usuarios where perfil = 'Chofer' and lightdata_id is not null;

  select count(*) into v_cerrados_count
  from fallidos_seguimiento
  where estatus <> 'pendiente'
    and (p_desde_seg is null or created_at >= p_desde_seg::timestamptz)
    and (p_hasta_seg is null or created_at < p_hasta_seg::timestamptz);

  if p_incluir_cerrados then
    select coalesce(json_agg(row_to_json(t)), '[]') into v_seguimiento
    from (
      select id, id_interno, duplicado, estatus, fecha_cierre,
             motivo_cierre, precio_descuento, observaciones, created_at,
             chofer_lightdata_id_cierre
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
    -- Pedido 2026-12-30: el `or e.id_interno in (select ...)` embebido en
    -- el mismo WHERE de envios (primer intento de este fix) hacía que el
    -- planner abandonara el índice de fecha_mercadopacks y escaneara TODA
    -- la tabla -- medido: de ~0.3-0.4s (caliente) a ~2-2.5s. Separar la
    -- búsqueda de "ya estuvo en seguimiento" en su PROPIA consulta (tabla
    -- chica, ~3.900 filas) y unir los ids con UNION deja que cada mitad
    -- mantenga su propio plan rápido -- medido: de vuelta a ~0.3-0.4s.
    select coalesce(array_agg(distinct x.id_interno), array[]::text[])
    into v_seg_ids
    from (
      select e.id_interno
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
      )
      union
      -- Un envío que YA estuvo alguna vez en fallidos_seguimiento nunca se
      -- descarta solo porque su `estado` actual dejó de calzar con los
      -- criterios de arriba -- si se reabrió (chofer distinto al que lo
      -- cerró), esa comparación la hace el cliente (construirFilasDesde) y
      -- necesita los datos acá.
      select id_interno from fallidos_seguimiento
    ) x;

    select coalesce(json_agg(row_to_json(t)), '[]') into v_seguimiento
    from (
      select id, id_interno, duplicado, estatus, chofer_lightdata_id_cierre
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
    'nombres_lightdata', v_nombres_lightdata,
    'candidatos', v_candidatos,
    'seguimiento', v_seguimiento,
    'cerrados_count', v_cerrados_count
  );
end;
$function$;

grant execute on function public.fallidos_pantalla_datos(timestamp with time zone, timestamp with time zone, text, text, boolean) to authenticated;

notify pgrst, 'reload schema';
