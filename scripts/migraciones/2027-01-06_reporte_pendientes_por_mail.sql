-- Pedido 2026-12-31: reporte diario en PDF de pendientes de ingreso. Lo
-- arma y envía el mismo script de Gmail que recibe el Excel, así que
-- necesita leer los pendientes ya descontados con lo que ingresó. Mismo
-- token de la recepción: solo da acceso a los pendientes, a nada más.
--
-- Rollback: drop function public.leer_colectas_pendientes(text);

create or replace function public.leer_colectas_pendientes(p_token text)
returns jsonb
language plpgsql stable security definer set search_path to 'public'
as $$
begin
  if not exists (
    select 1 from integraciones_tokens
    where nombre = 'colectas-pendientes'
      and token_sha256 = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
  ) then
    raise exception 'Token inválido' using errcode = '42501';
  end if;
  return colectas_pendientes_datos();
end $$;

revoke all on function public.leer_colectas_pendientes(text) from public, authenticated;
grant execute on function public.leer_colectas_pendientes(text) to anon, service_role;

notify pgrst, 'reload schema';
