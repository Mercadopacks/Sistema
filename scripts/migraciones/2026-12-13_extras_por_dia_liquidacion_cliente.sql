-- Pedido 2026-12-13: el PDF de Liquidación Clientes rearma "Detalle
-- diario" como lista (Pequeños/Grandes por zona + Extras: Turbos/
-- Colectas/Adicionales/Descuentos por día) -- ver js/ui/liquidacion-
-- vista.js. Turbos y los envíos ya tienen fecha propia en el detalle
-- itemizado existente (detalle_liquidacion_cliente()); Adicionales/
-- Descuentos/Colectas viven en liquidacion_extras_clientes (una fila por
-- carga, con su `fecha`), pero esa tabla nunca se había consultado desde
-- ninguna pantalla de cliente.
--
-- QUÉ MODIFICA: función nueva extras_por_dia_liquidacion_cliente(). No
-- toca tablas ni políticas existentes.
--
-- Por qué un RPC y no un select directo desde el navegador: la RLS de
-- liquidacion_extras_clientes (ver 2026-11-23e_liquidacion_extras.sql) es
-- "select to authenticated using (true)" -- sin filtrar por did_cliente,
-- porque hasta ahora solo la leía Liquidación Clientes (pantalla admin,
-- ya protegida por el permiso de vista "admin"). "Mis Liquidaciones" es
-- una pantalla de CLIENTE (tipo_usuario='cliente') -- un select directo
-- desde ahí habría quedado sin ningún filtro real de autorización (un
-- cliente logueado podría pedir, desde la consola del navegador, los
-- extras de OTRO cliente con solo cambiar el did_cliente del filtro).
-- Mismo criterio que el resto de esta pantalla (resumen_matriz_
-- liquidacion_cliente, detalle_liquidacion_cliente): security definer +
-- puede_ver_envio_de_cliente(), nunca una tabla de datos de cliente leída
-- directo desde el navegador sin ese guard.
create or replace function public.extras_por_dia_liquidacion_cliente(
  p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date
)
returns table(fecha date, importe numeric, nombre text, signo text)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  return query
  select le.fecha, le.importe, pte.nombre, pte.signo
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente
    and le.fecha >= p_fecha_inicio and le.fecha <= p_fecha_fin;
end;
$$;

revoke execute on function public.extras_por_dia_liquidacion_cliente(bigint, date, date) from public;
grant execute on function public.extras_por_dia_liquidacion_cliente(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
