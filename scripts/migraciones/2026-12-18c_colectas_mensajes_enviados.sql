-- Pedido 2026-12-18: hacer seguimiento de qué repartidores ya recibieron
-- el mensaje de WhatsApp con sus colectas del día (se genera y se envía
-- a diario, el día anterior al que corresponde la colecta, por si hubo
-- algún cambio de último momento). Sin esto no hay forma de saber quién
-- ya recibió el aviso y quién no.

create table if not exists public.colectas_mensajes_enviados (
  id bigint generated always as identity primary key,
  chofer_id bigint not null references public.choferes_roster(id),
  fecha date not null,
  enviado_en timestamptz not null default now(),
  unique (chofer_id, fecha)
);
create index if not exists colectas_mensajes_enviados_fecha_idx
  on public.colectas_mensajes_enviados (fecha);

alter table public.colectas_mensajes_enviados enable row level security;
create policy colectas_mensajes_enviados_select_autenticados on public.colectas_mensajes_enviados
  for select to authenticated using (true);
create policy colectas_mensajes_enviados_write_vista on public.colectas_mensajes_enviados
  for all to authenticated
  using (public.tiene_permiso_vista('colectas-planificacion'))
  with check (public.tiene_permiso_vista('colectas-planificacion'));

grant select, insert, update, delete on public.colectas_mensajes_enviados to authenticated;
grant all on public.colectas_mensajes_enviados to service_role;
grant usage, select on sequence public.colectas_mensajes_enviados_id_seq to authenticated, service_role;

notify pgrst, 'reload schema';
