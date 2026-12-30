-- Pedido 2026-12-30: recibir solo el Excel de pendientes Flex que llega
-- por mail. Un script de Google (scripts/gmail/flex_pendientes.gs) corre en
-- la casilla que lo recibe y llama a esta función.
--
-- El script NO usa la service role (daría acceso total a la base): usa la
-- clave pública más un token propio que solo sirve para cargar pendientes.
-- Acá se guarda el hash; el token en sí nunca va al repo.
--
-- Rollback:
--   drop function public.recibir_colectas_pendientes(text, text, timestamptz, jsonb);
--   drop table public.integraciones_tokens;

create table if not exists public.integraciones_tokens (
  nombre text primary key,
  token_sha256 text not null,
  creado_en timestamptz not null default now(),
  ultimo_uso timestamptz
);
alter table public.integraciones_tokens enable row level security;
-- Sin policies ni grants a propósito: solo la leen las funciones definer.
revoke all on public.integraciones_tokens from anon, authenticated;
grant all on public.integraciones_tokens to service_role;

create or replace function public.recibir_colectas_pendientes(
  p_token text, p_nombre_archivo text, p_corte timestamptz, p_filas jsonb
) returns integer
language plpgsql security definer set search_path to 'public'
as $$
begin
  update integraciones_tokens set ultimo_uso = now()
  where nombre = 'colectas-pendientes'
    and token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
  if not found then
    raise exception 'Token inválido' using errcode = '42501';
  end if;
  return importar_colectas_pendientes(p_nombre_archivo, p_corte, p_filas);
end $$;

revoke all on function public.recibir_colectas_pendientes(text, text, timestamptz, jsonb) from public, authenticated;
grant execute on function public.recibir_colectas_pendientes(text, text, timestamptz, jsonb) to anon, service_role;

notify pgrst, 'reload schema';
