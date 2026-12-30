-- Pedido 2027-01-02: "Por Envíos" tardaba 14s en devolver cualquier
-- búsqueda y terminaba mostrando "No se pudieron cargar los datos" (timeout
-- del lado del browser), aunque el envío buscado sí existiera.
--
-- Causa real: fallidos_buscar() hace `ilike '%texto%'` (no puede usar
-- índice btree) sobre public.envios (175.573 filas), joineado en vivo
-- contra envios_contacto_destinatario + choferes_roster + fallidos_seguimiento,
-- Y ESE JOIN+FILTRO COMPLETO SE EJECUTABA DOS VECES (una para "candidatos",
-- otra para "seguimiento") -- medido en producción, ~2.9s por corrida de la
-- parte más pesada (candidatos), más la segunda corrida duplicada + overhead.
--
-- Fix (2 partes, ambas medidas en producción con ROLLBACK):
-- 1. Índices GIN trigram (pg_trgm ya estaba instalado) en cada columna de
--    texto libre que se busca con ilike '%...%' -- sin esto ningún índice
--    sirve para un patrón con comodín al principio.
-- 2. Reescribe el filtro de join-con-OR (que fuerza un seq scan de toda la
--    tabla) por un UNION de búsquedas independientes por columna -- cada
--    una puede usar su propio índice trigram por separado, y Postgres solo
--    junta los id_interno resultantes al final. Medido: la parte más
--    pesada de la consulta (candidatos) pasó de ~2.9s a ~37ms.
--
-- CÓMO REVERTIR: ver el `create or replace function` anterior en
-- scripts/migraciones/ (no hay ninguno previo que la defina -- esta función
-- ya estaba en producción antes de este repo de migraciones; para revertir
-- solo el comportamiento, quitar los índices nuevos y restaurar el cuerpo
-- original con el join+OR de más arriba, documentado en este mismo comentario).

create index if not exists envios_tracking_trgm_idx on public.envios using gin (tracking gin_trgm_ops);
create index if not exists envios_cliente_trgm_idx on public.envios using gin (cliente gin_trgm_ops);
create index if not exists envios_localidad_trgm_idx on public.envios using gin (localidad gin_trgm_ops);
create index if not exists envios_cadete_trgm_idx on public.envios using gin (cadete gin_trgm_ops);
create index if not exists envios_contacto_direccion_trgm_idx on public.envios_contacto_destinatario using gin (direccion gin_trgm_ops);
create index if not exists choferes_roster_nombre_trgm_idx on public.choferes_roster using gin (nombre gin_trgm_ops);
create index if not exists fallidos_seguimiento_observaciones_trgm_idx on public.fallidos_seguimiento using gin (observaciones gin_trgm_ops);

create or replace function public.fallidos_buscar(p_texto text)
 returns json
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_mapeo json;
  v_nombres json;
  v_candidatos json;
  v_seguimiento json;
  v_patron text;
begin
  if not tiene_permiso_vista('fallidos') then
    raise exception 'Sin permiso para acceder a Fallidos y Cambios';
  end if;
  if p_texto is null or length(trim(p_texto)) < 2 then
    raise exception 'Ingresá al menos 2 caracteres para buscar';
  end if;
  v_patron := '%' || trim(p_texto) || '%';

  select coalesce(json_agg(json_build_object('estado', estado, 'tipo', tipo, 'destino', destino)), '[]')
  into v_mapeo from parametros_fallidos_mapeo;

  select coalesce(json_agg(json_build_object('nombre', nombre, 'lightdata_id', lightdata_id)), '[]')
  into v_nombres from choferes_roster where lightdata_id is not null;

  -- Pedido 2027-01-02: antes era un único join de envios contra las otras 3
  -- tablas con un WHERE de 7 condiciones ilike unidas por OR -- Postgres no
  -- puede usar índice para eso (fuerza seq scan completo), y encima se
  -- ejecutaba dos veces. Ahora cada columna se busca por separado (cada
  -- una contra su propio índice trigram) y se unen los id_interno con UNION.
  with coincidencias as (
    select id_interno from envios where tracking ilike v_patron
    union
    select id_interno from envios where cliente ilike v_patron
    union
    select id_interno from envios where localidad ilike v_patron
    union
    select id_interno from envios where cadete ilike v_patron
    union
    select e.id_interno from envios e
      join envios_contacto_destinatario c on c.id_interno = e.id_interno
      where c.direccion ilike v_patron
    union
    select e.id_interno from envios e
      join choferes_roster r on r.lightdata_id = e.chofer_lightdata_id
      where r.nombre ilike v_patron
    union
    select id_interno from fallidos_seguimiento where observaciones ilike v_patron
  )
  select coalesce(json_agg(row_to_json(t)), '[]') into v_candidatos
  from (
    select e.id_interno, e.tracking, e.cliente, e.localidad, e.cadete,
           e.chofer_lightdata_id, e.estado, e.fecha_mercadopacks,
           e.logistica_inversa, e.logistica_inversa_real, e.observaciones,
           e.origen, c.direccion
    from envios e
    join coincidencias m on m.id_interno = e.id_interno
    left join envios_contacto_destinatario c on c.id_interno = e.id_interno
  ) t;

  with coincidencias as (
    select id_interno from envios where tracking ilike v_patron
    union
    select id_interno from envios where cliente ilike v_patron
    union
    select id_interno from envios where localidad ilike v_patron
    union
    select id_interno from envios where cadete ilike v_patron
    union
    select e.id_interno from envios e
      join envios_contacto_destinatario c on c.id_interno = e.id_interno
      where c.direccion ilike v_patron
    union
    select e.id_interno from envios e
      join choferes_roster r on r.lightdata_id = e.chofer_lightdata_id
      where r.nombre ilike v_patron
    union
    select id_interno from fallidos_seguimiento where observaciones ilike v_patron
  )
  select coalesce(json_agg(row_to_json(t)), '[]') into v_seguimiento
  from (
    select distinct s.id, s.id_interno, s.duplicado, s.estatus, s.fecha_cierre,
           s.motivo_cierre, s.precio_descuento, s.observaciones, s.created_at,
           s.chofer_lightdata_id_cierre
    from fallidos_seguimiento s
    join coincidencias m on m.id_interno = s.id_interno
  ) t;

  return json_build_object(
    'mapeo', v_mapeo,
    'nombres', v_nombres,
    'candidatos', v_candidatos,
    'seguimiento', v_seguimiento
  );
end;
$function$;

grant execute on function public.fallidos_buscar(text) to authenticated;

notify pgrst, 'reload schema';
