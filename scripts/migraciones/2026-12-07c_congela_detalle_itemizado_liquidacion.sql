-- Seguimiento 2026-12-07: el resumen por zona/tamaño ya quedaba congelado
-- (liquidacion_cliente_detalle), pero el DETALLE ITEMIZADO (fila por
-- envío, "Detalle de liquidación" en pantalla) seguía saliendo de
-- detalle_liquidacion_cliente() en vivo -- mismo bug, un nivel más abajo:
-- se liquidó con $3.600, después se corrigió el precio a $2.600, y la
-- tabla de "Detalle" mostraba $2.600 en cada fila mientras el resumen de
-- arriba seguía bien en $3.600.
--
-- Se congela también acá, igual que el resumen: al generar, se guarda una
-- copia fiel de cada fila que se vio/confirmó -- una liquidación
-- "generada" nunca vuelve a leer detalle_liquidacion_cliente() en vivo
-- (puede ser varios miles de filas, sin problema -- JS lo inserta en
-- lotes).

create table if not exists public.liquidacion_cliente_detalle_envio (
  id bigint generated always as identity primary key,
  liquidacion_cliente_id bigint not null references public.liquidaciones_clientes(id) on delete cascade,
  did_cliente bigint not null references public.lightdata_clientes(did),
  tipo text,
  fecha date,
  cuenta text,
  direccion text,
  localidad text,
  zona text,
  tamano text,
  monto numeric,
  id_venta text,
  id_interno text,
  tamano_real text
);
create index if not exists liquidacion_cliente_detalle_envio_liquidacion_idx
  on public.liquidacion_cliente_detalle_envio(liquidacion_cliente_id);

alter table public.liquidacion_cliente_detalle_envio enable row level security;

create policy "liquidacion_cliente_detalle_envio select" on public.liquidacion_cliente_detalle_envio
  for select to authenticated
  using (public.puede_ver_envio_de_cliente(did_cliente));
create policy "liquidacion_cliente_detalle_envio insert" on public.liquidacion_cliente_detalle_envio
  for insert to authenticated
  with check (public.tiene_permiso_vista('admin'));
create policy "liquidacion_cliente_detalle_envio update" on public.liquidacion_cliente_detalle_envio
  for update to authenticated
  using (public.tiene_permiso_vista('admin')) with check (public.tiene_permiso_vista('admin'));
create policy "liquidacion_cliente_detalle_envio delete" on public.liquidacion_cliente_detalle_envio
  for delete to authenticated
  using (public.tiene_permiso_vista('admin'));

grant select, insert, update, delete on public.liquidacion_cliente_detalle_envio to authenticated;
grant all on public.liquidacion_cliente_detalle_envio to service_role;
grant usage on sequence public.liquidacion_cliente_detalle_envio_id_seq to authenticated, service_role;

-- Backfill: las liquidaciones ya generadas (no las anuladas -- esas ya NO
-- leen congelado, ver seguimiento de la misma fecha) no tienen todavía su
-- detalle itemizado congelado. Con los precios de HOY (no es perfecto para
-- las que ya tuvieron un cambio de precio hasta ahora, pero iguala a todas
-- desde acá en más).
insert into public.liquidacion_cliente_detalle_envio
  (liquidacion_cliente_id, did_cliente, tipo, fecha, cuenta, direccion, localidad, zona, tamano, monto, id_venta, id_interno, tamano_real)
select lc.id, lc.did_cliente, d.tipo, d.fecha, d.cuenta, d.direccion, d.localidad, d.zona, d.tamano, d.monto, d.id_venta, d.id_interno, d.tamano_real
from public.liquidaciones_clientes lc
cross join lateral public.detalle_liquidacion_cliente(lc.did_cliente, lc.fecha_inicio, lc.fecha_fin) d
where lc.estado = 'generada'
  and not exists (select 1 from public.liquidacion_cliente_detalle_envio e where e.liquidacion_cliente_id = lc.id);
