-- Pedido 2026-12-09: la grilla de Liquidación Clientes no muestra
-- cuándo se generó/anuló cada liquidación, ni hay forma de ver el
-- historial de esos cambios (generó, anuló, volvió a generar).
--
-- Mismo patrón ya usado en 2026-12-07_historial_precios_cliente_y_
-- congelado_liquidacion.sql (sección B, liquidacion_cliente_detalle):
-- la tabla de historial duplica did_cliente para que la política de
-- RLS de lectura sea simple (puede_ver_envio_de_cliente), sin necesitar
-- un join contra liquidaciones_clientes en la policy.
--
-- Un solo trigger BEFORE INSERT OR UPDATE cubre generar (RPC
-- generar_liquidacion_cliente, que hace "on conflict do update"),
-- anular (UPDATE directo desde liquidacion-clientes.js) y guardar
-- borrador (upsert) SIN tocar ese código existente -- ve cualquier
-- INSERT/UPDATE sobre liquidaciones_clientes sin importar su origen.
-- Al ser BEFORE, NEW.id ya existe (columna "generated always as
-- identity") incluso en INSERT, así que se puede insertar el historial
-- referenciándolo en el mismo trigger que ajusta NEW.estado_actualizado_en.

alter table public.liquidaciones_clientes
  add column if not exists estado_actualizado_en timestamptz;

update public.liquidaciones_clientes
set estado_actualizado_en = coalesce(generado_en, creado_en)
where estado_actualizado_en is null;

create table if not exists public.liquidaciones_clientes_historial_estado (
  id bigint generated always as identity primary key,
  liquidacion_cliente_id bigint not null references public.liquidaciones_clientes(id) on delete cascade,
  did_cliente bigint not null references public.lightdata_clientes(did),
  estado_anterior text,
  estado_nuevo text not null,
  cambiado_en timestamptz not null default now(),
  cambiado_por uuid references auth.users(id)
);

create index if not exists liquidaciones_clientes_historial_estado_liq_idx
  on public.liquidaciones_clientes_historial_estado(liquidacion_cliente_id);

alter table public.liquidaciones_clientes_historial_estado enable row level security;

drop policy if exists "liquidaciones_clientes_historial_estado_select" on public.liquidaciones_clientes_historial_estado;
create policy "liquidaciones_clientes_historial_estado_select" on public.liquidaciones_clientes_historial_estado
  for select to authenticated
  using (public.puede_ver_envio_de_cliente(did_cliente));

-- Ley del proyecto: toda tabla nueva necesita su grant explícito, no
-- solo las policies de RLS -- acá solo select (el insert únicamente lo
-- hace el trigger, que corre como security definer y no pasa por RLS
-- ni por los grants del rol que disparó el UPDATE/INSERT original).
grant select on public.liquidaciones_clientes_historial_estado to authenticated;

create or replace function public.fn_historial_estado_liquidacion_cliente()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  new.estado_actualizado_en := now();
  if tg_op = 'INSERT' or old.estado is distinct from new.estado then
    insert into public.liquidaciones_clientes_historial_estado
      (liquidacion_cliente_id, did_cliente, estado_anterior, estado_nuevo, cambiado_por)
    values (
      new.id, new.did_cliente,
      case when tg_op = 'INSERT' then null else old.estado end,
      new.estado,
      auth.uid()
    );
  end if;
  return new;
end;
$$;

drop trigger if exists trg_historial_estado_liquidacion_cliente on public.liquidaciones_clientes;
create trigger trg_historial_estado_liquidacion_cliente
  before insert or update on public.liquidaciones_clientes
  for each row
  execute function public.fn_historial_estado_liquidacion_cliente();

notify pgrst, 'reload schema';
