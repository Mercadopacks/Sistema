-- Pedido 2026-12-30: Colectas · Pendientes de ingreso. Muestra los
-- paquetes Flex que todavía no entraron, a partir del Excel que llega por
-- mail (flex-pendientes-AAAA-MM-DD-HHMM.xlsx). Cada archivo es una foto
-- completa ("corte"): la pantalla usa el último, y descuenta en vivo los
-- que ya existen en `envios` (cruce por tracking = columna "Envío").
--
-- Los datos incluyen direcciones de compradores: se leen y escriben solo
-- con permiso sobre la vista, no con `using (true)`.
--
-- Rollback:
--   drop function public.colectas_pendientes_datos();
--   drop function public.importar_colectas_pendientes(text, timestamptz, jsonb);
--   drop table public.colectas_pendientes_envios, public.colectas_pendientes_cortes;
--   delete from public.parametros_vistas where clave = 'colectas-pendientes';

create table if not exists public.colectas_pendientes_cortes (
  id bigint generated always as identity primary key,
  corte timestamptz not null unique,
  nombre_archivo text not null,
  cargado_en timestamptz not null default now()
);

create table if not exists public.colectas_pendientes_envios (
  corte_id bigint not null references public.colectas_pendientes_cortes(id) on delete cascade,
  tracking text not null,
  id_venta text,
  cuenta text,
  fecha_entrega date,
  tamano text not null check (tamano in ('Grande', 'Chico', 'Sin clasificar')),
  direccion text,
  localidad text,
  provincia text,
  cp text,
  latitud double precision,
  longitud double precision,
  producto text,
  sku text,
  unidades integer,
  primary key (corte_id, tracking)
);

alter table public.colectas_pendientes_cortes enable row level security;
alter table public.colectas_pendientes_envios enable row level security;
create policy colectas_pendientes_cortes_vista on public.colectas_pendientes_cortes
  for all to authenticated
  using (public.tiene_permiso_vista('colectas-pendientes'))
  with check (public.tiene_permiso_vista('colectas-pendientes'));
create policy colectas_pendientes_envios_vista on public.colectas_pendientes_envios
  for all to authenticated
  using (public.tiene_permiso_vista('colectas-pendientes'))
  with check (public.tiene_permiso_vista('colectas-pendientes'));

revoke all on public.colectas_pendientes_cortes, public.colectas_pendientes_envios from anon;
grant select, insert, update, delete on public.colectas_pendientes_cortes, public.colectas_pendientes_envios to authenticated;
grant all on public.colectas_pendientes_cortes, public.colectas_pendientes_envios to service_role;
grant usage, select on sequence public.colectas_pendientes_cortes_id_seq to authenticated, service_role;

-- Guarda un archivo completo en una sola transacción. Volver a cargar el
-- mismo corte lo reemplaza (no duplica).
create or replace function public.importar_colectas_pendientes(
  p_nombre_archivo text, p_corte timestamptz, p_filas jsonb
) returns integer
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_corte_id bigint;
  v_cantidad integer;
begin
  if not public.tiene_permiso_vista('colectas-pendientes') then
    raise exception 'Sin permiso para cargar pendientes de ingreso' using errcode = '42501';
  end if;
  if p_corte is null or jsonb_typeof(p_filas) is distinct from 'array' then
    raise exception 'Archivo inválido' using errcode = '22023';
  end if;

  insert into colectas_pendientes_cortes (corte, nombre_archivo)
  values (p_corte, p_nombre_archivo)
  on conflict (corte) do update set nombre_archivo = excluded.nombre_archivo, cargado_en = now()
  returning id into v_corte_id;

  delete from colectas_pendientes_envios where corte_id = v_corte_id;

  insert into colectas_pendientes_envios (
    corte_id, tracking, id_venta, cuenta, fecha_entrega, tamano, direccion,
    localidad, provincia, cp, latitud, longitud, producto, sku, unidades)
  select distinct on (f.tracking)
    v_corte_id, f.tracking, f.id_venta, f.cuenta, f.fecha_entrega, f.tamano, f.direccion,
    f.localidad, f.provincia, f.cp, f.latitud, f.longitud, f.producto, f.sku, f.unidades
  from jsonb_to_recordset(p_filas) as f(
    tracking text, id_venta text, cuenta text, fecha_entrega date, tamano text, direccion text,
    localidad text, provincia text, cp text, latitud double precision, longitud double precision,
    producto text, sku text, unidades integer)
  where coalesce(f.tracking, '') <> ''
  order by f.tracking;

  get diagnostics v_cantidad = row_count;
  return v_cantidad;
end $$;

-- Último corte con cada envío y su estado en Lightdata (null = todavía no
-- ingresó). Devuelve un solo jsonb: evita el tope de 1000 filas de la API.
create or replace function public.colectas_pendientes_datos()
returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_corte colectas_pendientes_cortes;
begin
  if not public.tiene_permiso_vista('colectas-pendientes') then
    raise exception 'Sin permiso para ver pendientes de ingreso' using errcode = '42501';
  end if;

  select * into v_corte from colectas_pendientes_cortes order by corte desc limit 1;
  if v_corte.id is null then return null; end if;

  return jsonb_build_object(
    'corte', v_corte.corte,
    'nombre_archivo', v_corte.nombre_archivo,
    'envios', coalesce((
      select jsonb_agg((to_jsonb(p) - 'corte_id') || jsonb_build_object('estado_sistema', e.estado, 'ingreso', e.fecha_mercadopacks))
      from colectas_pendientes_envios p
      left join lateral (
        select coalesce(x.estado, 'Ingresado') as estado, x.fecha_mercadopacks
        from envios x where x.tracking = p.tracking
        order by x.fecha_mercadopacks desc nulls last limit 1
      ) e on true
      where p.corte_id = v_corte.id
    ), '[]'::jsonb));
end $$;

revoke all on function public.importar_colectas_pendientes(text, timestamptz, jsonb) from public, anon;
revoke all on function public.colectas_pendientes_datos() from public, anon;
grant execute on function public.importar_colectas_pendientes(text, timestamptz, jsonb) to authenticated, service_role;
grant execute on function public.colectas_pendientes_datos() to authenticated, service_role;

insert into public.parametros_vistas (clave, label, visible_para_clientes, visible_para_administrativos, visible_para_repartidores)
values ('colectas-pendientes', 'Colectas · Pendientes de ingreso', false, true, false)
on conflict (clave) do nothing;

notify pgrst, 'reload schema';
