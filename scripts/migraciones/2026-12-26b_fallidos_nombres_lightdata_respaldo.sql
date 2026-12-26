-- Pedido 2026-12-26: en "Por repartidor" (Fallidos y Cambios) aparecían
-- DOS filas distintas, ambas tituladas "Sin repartidor" -- confirmado
-- con el usuario que no eran el mismo grupo. Causa real: hay choferes
-- activos en LightData (ej. lightdata_id 678 "kevin vargas", 1342
-- "Carlos Moreno", 1530 "Nicolas Llanes") que NUNCA se vincularon a
-- choferes_roster porque el sincronizador automático
-- (sincronizar_lightdata.py, vincular_choferes()) encontró un nombre
-- homónimo ya vinculado a OTRO lightdata_id (ej. "Kevin Vargas" en el
-- roster ya está atado al id 1436, no al 678) y, para no pisarlo ni
-- duplicarlo, lo dejó pendiente de revisión manual -- solo lo logueaba
-- por consola, nadie lo vio nunca. nombreRepartidorFallido() (fallidos.js)
-- solo sabe resolver el nombre vía choferes_roster, así que estos 3 casos
-- caían al fallback literal "Sin repartidor", indistinguibles entre sí y
-- de un caso realmente sin ningún chofer asignado.
--
-- Fix (frontend, en el mismo commit que esta migración): fallidos.js
-- ahora usa `lightdata_usuarios` (nombre+apellido reales, siempre
-- vinculados por lightdata_id -- es la tabla que sincroniza 1:1 con
-- LightData) como respaldo cuando el roster no tiene ese id, así que
-- esas filas muestran el nombre real en vez de "Sin repartidor". Esto
-- no resuelve el choque de fondo (sigue siendo necesario decidir a mano
-- en el ABM de Choferes si es la misma persona con un lightdata_id
-- nuevo o un homónimo real) pero al menos dejan de verse como genéricas
-- e indistinguibles.
--
-- QUÉ MODIFICA: reemplaza la función fallidos_pantalla_datos (mismos 5
-- parámetros, sin cambios de firma) agregando 'nombres_lightdata' al
-- JSON de salida. No toca tablas.
-- CÓMO REVERTIR: recrear la versión anterior desde
-- 2026-12-26_fix_fallidos_seguimiento_pendiente_invisible.sql.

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

  -- Respaldo: nombre real de LightData para choferes activos que todavía
  -- no están vinculados en choferes_roster (ver cabecera).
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
    'nombres_lightdata', v_nombres_lightdata,
    'candidatos', v_candidatos,
    'seguimiento', v_seguimiento,
    'cerrados_count', v_cerrados_count
  );
end;
$$;

notify pgrst, 'reload schema';
