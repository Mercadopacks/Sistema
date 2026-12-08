-- Optimización de carga de "Fallidos y Cambios" (reporte del usuario:
-- ~8s para que la pantalla quede con datos definitivos).
--
-- Medido con EXPLAIN (ANALYZE, BUFFERS) contra producción antes de
-- escribir esta migración: los índices de
-- 2026-11-18_indices_envios_fallidos.sql YA alcanzan (consulta por
-- estado con array literal: 4.7ms vía envios_estado_idx; consulta de
-- "Cambio" OR+ILIKE: 15-30ms vía BitmapOr sobre los 3 índices de esa
-- migración). NO hace falta columna nueva ni trigger. Confirmado también
-- que pasar el array de estados como SUBCONSULTA o JOIN contra
-- parametros_fallidos_mapeo en el WHERE rompe el plan (Seq Scan, ~7s) —
-- por eso esta función recibe el array de estados como parámetro
-- literal (p_estados text[]), nunca como subconsulta interna.
--
-- El ahorro real: hoy `cargarFallidos()` hace 2 consultas separadas
-- (por estado, y por señal de "Cambio"), cada una paginada en hasta 2
-- páginas de 1000 filas -- hasta 4 round-trips. Esta función las
-- unifica en una sola consulta/round-trip (sigue paginable igual que
-- antes vía .range() sobre la misma función).
--
-- No es security definer (sigue el patrón de resumen_envios, no el de
-- las RPC de mis-liquidaciones.js): es una RPC interna/admin, confía en
-- la RLS ya optimizada de "envios" (ver 2026-12-05c_fix_rls_envios_perf.sql,
-- confirmado con EXPLAIN que con esa RLS real aplicada la consulta por
-- estado sigue tomando ~15ms, no agrega costo relevante).

create or replace function public.fallidos_envios_candidatos(
  p_estados text[],
  p_desde timestamptz default null,
  p_hasta timestamptz default null
)
returns table (
  id_interno text,
  tracking text,
  cliente text,
  localidad text,
  cadete text,
  chofer_lightdata_id bigint,
  estado text,
  fecha_mercadopacks timestamptz,
  logistica_inversa text,
  logistica_inversa_real boolean,
  observaciones text,
  origen text,
  direccion text
)
language sql
stable
as $$
  select
    e.id_interno, e.tracking, e.cliente, e.localidad, e.cadete, e.chofer_lightdata_id,
    e.estado, e.fecha_mercadopacks, e.logistica_inversa, e.logistica_inversa_real,
    e.observaciones, e.origen, c.direccion
  from public.envios e
  left join public.envios_contacto_destinatario c on c.id_interno = e.id_interno
  where (
      (
        e.estado = any (p_estados)
        and (p_desde is null or e.fecha_mercadopacks >= p_desde)
        and (p_hasta is null or e.fecha_mercadopacks < p_hasta)
      )
      or (
        (
          e.logistica_inversa_real = true
          or (e.logistica_inversa is not null and e.logistica_inversa not ilike 'no')
          or e.observaciones ilike '%cambio%'
        )
        and (p_desde is null or e.fecha_mercadopacks >= p_desde)
        and (p_hasta is null or e.fecha_mercadopacks < p_hasta)
      )
    );
$$;

revoke all on function public.fallidos_envios_candidatos(text[], timestamptz, timestamptz) from public, anon;
grant execute on function public.fallidos_envios_candidatos(text[], timestamptz, timestamptz) to authenticated;

notify pgrst, 'reload schema';
