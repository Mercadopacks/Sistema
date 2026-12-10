-- Optimización de rendimiento de "Fallidos y Cambios" (reporte del
-- usuario: ~5s cada vez que entra a la pantalla, debería ser inmediato).
--
-- Causa raíz: `cargarFallidos()` disparaba ~8 peticiones HTTP paralelas
-- a PostgREST (mapeo, umbrales, roster paginado ×2, candidatos
-- paginados ×2, seguimiento paginado ×2), cada una con overhead de
-- TLS/auth/evaluación de RLS. Aunque en Postgres cada consulta tarda
-- pocos ms, los round-trips de red acumulan los 5+ segundos percibidos.
--
-- Fix: una única función `security definer` que ejecuta TODAS las
-- consultas del lado del servidor y devuelve un solo JSONB:
-- 1. 1 round-trip HTTP en vez de ~8
-- 2. Sin paginación (no pasa por el límite de 1000 filas de PostgREST)
-- 3. Sin overhead de RLS repetido sobre `envios` (security definer la
--    bypasea; guard propio vía tiene_permiso_vista)
-- 4. Los envíos de casos cerrados sin match ("faltantes") se resuelven
--    dentro de la misma consulta, eliminando las idas y vueltas seriales
--    del paso C actual
--
-- Incluye también el índice sobre fallidos_seguimiento(created_at) que
-- estaba pendiente de aplicar.
--
-- QUÉ MODIFICA: 1 índice nuevo + 1 función nueva (aditivo, no toca
-- nada existente).
-- CÓMO REVERTIR: drop function public.fallidos_pantalla_datos;
--                drop index public.fallidos_seguimiento_created_at_idx;

-- Índice pendiente (ya validado con ROLLBACK en sesión anterior)
create index if not exists fallidos_seguimiento_created_at_idx
  on public.fallidos_seguimiento (created_at);

create or replace function public.fallidos_pantalla_datos(
  p_desde timestamptz default null,
  p_hasta timestamptz default null,
  p_desde_seg text default null,
  p_hasta_seg text default null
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

  -- Seguimiento primero: necesitamos sus id_internos para incluir los
  -- "faltantes" (casos cerrados cuyo envío ya no matchea por estado)
  -- directamente en la query de candidatos, sin CTE+NOT EXISTS costosa.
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

  -- Candidatos: envíos que matchean los criterios de fallido/cambio
  -- O cuyo id_interno aparece en seguimiento (array literal, no EXISTS
  -- correlado — Postgres usa índice sobre envios(id_interno) para el
  -- ANY y no recorre toda la tabla).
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

  return json_build_object(
    'mapeo', v_mapeo,
    'umbrales', v_umbrales,
    'nombres', v_nombres,
    'candidatos', v_candidatos,
    'seguimiento', v_seguimiento
  );
end;
$$;

-- CÓMO REVERTIR: drop function public.fallidos_pantalla_datos(timestamptz, timestamptz, text, text);

revoke execute on function public.fallidos_pantalla_datos(timestamptz, timestamptz, text, text) from public;
grant execute on function public.fallidos_pantalla_datos(timestamptz, timestamptz, text, text) to authenticated;

notify pgrst, 'reload schema';
