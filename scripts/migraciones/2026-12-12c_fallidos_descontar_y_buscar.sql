-- Fallidos y Cambios: vista "A descontar" + buscador global.
--
-- Pedido 2026-12-12 (1/2): agregar una tercera "Vista" en el combo
-- Por repartidor/Por Envíos llamada "A descontar", que liste TODO el
-- historial (no el tope de 21 días) de casos marcados
-- estatus='descontar', con su monto editable (al marcar un caso como
-- "a descontar" muchas veces todavía no se conoce el valor real del
-- producto) y un estado "Liquidado" para dejarlos de solo consulta una
-- vez pagados. Hoy esto no se puede ver en ningún lado salvo filtrando
-- "Cerrados" + "Descontar al repartidor" a mano, sin forma de marcarlos
-- como ya pagados ni de distinguir pendientes de liquidar de ya
-- liquidados.
--
-- Pedido 2026-12-12 (2/2): el buscador de "Por Envíos" (buscar-fallidos)
-- solo filtraba en JS sobre las filas ya traídas al navegador (ventana
-- de 21 días, y cerrados solo si ya se habían cargado) -- el usuario
-- reportó buscar algo que SÍ existe (por dirección, tracking, etc.) y
-- no encontrarlo. Decisión del usuario: que busque en TODO el
-- historial, ignorando los filtros de Tipo/Destino/Estatus y la
-- ventana de 21 días. Se agrega fallidos_buscar(p_texto) para resolver
-- esa búsqueda del lado del servidor, sin bajar miles de filas al
-- navegador (CLAUDE.md §5). Usa `ilike '%texto%'` a propósito -- es un
-- buscador explícito de texto libre pedido por el usuario (no un
-- listado que arrastra un filtro de columna), así que el wildcard
-- inicial es inevitable; no es el patrón que la regla de CLAUDE.md
-- busca evitar (subconsultas/JOIN dentro del WHERE de un listado).
--
-- QUÉ MODIFICA:
--   - fallidos_seguimiento: agrega columnas liquidado/liquidado_en.
--   - función nueva fallidos_a_descontar().
--   - función nueva fallidos_buscar(text).
-- CÓMO REVERTIR:
--   drop function if exists public.fallidos_a_descontar();
--   drop function if exists public.fallidos_buscar(text);
--   alter table public.fallidos_seguimiento
--     drop column if exists liquidado, drop column if exists liquidado_en;

alter table public.fallidos_seguimiento
  add column if not exists liquidado boolean not null default false,
  add column if not exists liquidado_en timestamptz;

create or replace function public.fallidos_a_descontar()
returns json
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_filas json;
begin
  if not tiene_permiso_vista('fallidos') then
    raise exception 'Sin permiso para acceder a Fallidos y Cambios';
  end if;

  select coalesce(json_agg(row_to_json(t)), '[]') into v_filas
  from (
    select s.id, s.id_interno, s.fecha_cierre, s.observaciones,
           s.motivo_cierre, s.precio_descuento, s.liquidado, s.liquidado_en,
           s.chofer_lightdata_id_cierre,
           e.tracking, e.cliente, e.localidad, e.origen, c.direccion
    from fallidos_seguimiento s
    left join envios e on e.id_interno = s.id_interno
    left join envios_contacto_destinatario c on c.id_interno = s.id_interno
    where s.estatus = 'descontar'
    order by s.fecha_cierre desc nulls last, s.id desc
  ) t;

  return v_filas;
end;
$$;

revoke execute on function public.fallidos_a_descontar() from public;
grant execute on function public.fallidos_a_descontar() to authenticated;

create or replace function public.fallidos_buscar(p_texto text)
returns json
language plpgsql
stable
security definer
set search_path to 'public'
as $$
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

  select coalesce(json_agg(row_to_json(t)), '[]') into v_candidatos
  from (
    select distinct e.id_interno, e.tracking, e.cliente, e.localidad, e.cadete,
           e.chofer_lightdata_id, e.estado, e.fecha_mercadopacks,
           e.logistica_inversa, e.logistica_inversa_real, e.observaciones,
           e.origen, c.direccion
    from envios e
    left join envios_contacto_destinatario c on c.id_interno = e.id_interno
    left join choferes_roster r on r.lightdata_id = e.chofer_lightdata_id
    left join fallidos_seguimiento s on s.id_interno = e.id_interno
    where e.tracking ilike v_patron
       or e.cliente ilike v_patron
       or e.localidad ilike v_patron
       or e.cadete ilike v_patron
       or c.direccion ilike v_patron
       or r.nombre ilike v_patron
       or s.observaciones ilike v_patron
  ) t;

  select coalesce(json_agg(row_to_json(t)), '[]') into v_seguimiento
  from (
    select distinct s.id, s.id_interno, s.duplicado, s.estatus, s.fecha_cierre,
           s.motivo_cierre, s.precio_descuento, s.observaciones, s.created_at,
           s.chofer_lightdata_id_cierre
    from fallidos_seguimiento s
    join envios e on e.id_interno = s.id_interno
    left join envios_contacto_destinatario c on c.id_interno = e.id_interno
    left join choferes_roster r on r.lightdata_id = e.chofer_lightdata_id
    where e.tracking ilike v_patron
       or e.cliente ilike v_patron
       or e.localidad ilike v_patron
       or e.cadete ilike v_patron
       or c.direccion ilike v_patron
       or r.nombre ilike v_patron
       or s.observaciones ilike v_patron
  ) t;

  return json_build_object(
    'mapeo', v_mapeo,
    'nombres', v_nombres,
    'candidatos', v_candidatos,
    'seguimiento', v_seguimiento
  );
end;
$$;

revoke execute on function public.fallidos_buscar(text) from public;
grant execute on function public.fallidos_buscar(text) to authenticated;

notify pgrst, 'reload schema';
