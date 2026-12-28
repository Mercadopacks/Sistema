-- Pedido 2026-12-29: 2 envíos de Andrés Rodríguez (tracking TZI537,
-- id_interno 1361266) no aparecían en Fallidos y Cambios a pesar de que el
-- "reabierto" (reapertura de un caso YA cerrado, cuando se reasigna a OTRO
-- chofer -- función construirFilasDesde() en fallidos.js, pedido
-- 2026-12-10) debería haberlo mostrado de nuevo como pendiente: se había
-- cerrado como "recibido_planta" con chofer_lightdata_id_cierre=1311, y
-- ahora Lightdata lo tiene asignado a Andrés (384) -- justo el caso que la
-- reapertura existe para cubrir.
--
-- Causa real: `fallidos_pantalla_datos()` (reescrita en la migración
-- 2026-12-26 para el bug de "Fallidos Seguimiento Pendiente Invisible")
-- selecciona de `fallidos_seguimiento` una lista fija de columnas en sus
-- 2 ramas (con/sin cerrados) que NUNCA incluyó `chofer_lightdata_id_cierre`
-- -- la función del cliente (`construirFilasDesde`) necesita ese valor
-- para decidir si un caso cerrado se reabrió, y sin él la condición
-- `original.chofer_lightdata_id_cierre != null` siempre da falso, así que
-- la reapertura nunca puede dispararse (aunque el resto de la lógica esté
-- bien) -- el caso queda "cerrado" para siempre aun reasignado a otro
-- chofer. Se agrega esa columna a las 2 listas de columnas.
create or replace function public.fallidos_pantalla_datos(
  p_desde timestamp with time zone default null,
  p_hasta timestamp with time zone default null,
  p_desde_seg text default null,
  p_hasta_seg text default null,
  p_incluir_cerrados boolean default false
)
returns json
language plpgsql
stable
security definer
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

grant execute on function public.fallidos_pantalla_datos(timestamptz, timestamptz, text, text, boolean) to authenticated;

notify pgrst, 'reload schema';
