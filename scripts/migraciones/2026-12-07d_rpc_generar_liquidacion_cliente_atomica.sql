-- Seguimiento 2026-12-07: generar una liquidación (sobre todo de un
-- cliente grande, ej. Mix Store con +5000 envíos en el período) tardaba
-- más de 5 segundos del lado del navegador -- no porque las consultas en
-- sí sean lentas (cada una corre en <1-2s contra la base), sino porque el
-- flujo entero vivía en el cliente: traer resumen_matriz, traer precios,
-- traer detalle_liquidacion_cliente PAGINADO de a 1000 filas y en
-- SECUENCIA (6 páginas × ~1.5s = ~9s solo para traer el detalle de Mix
-- Store), y después volver a INSERTAR todo eso de vuelta en lotes de 500
-- -- cada paso es una ida y vuelta de red completa.
--
-- Se mueve todo "Generar" a una sola función en la base: calcula los
-- totales, graba liquidaciones_clientes y congela los 2 snapshots
-- (liquidacion_cliente_detalle + liquidacion_cliente_detalle_envio) en UNA
-- sola transacción, sin que el detalle itemizado (que puede ser miles de
-- filas) tenga que viajar por la red para volver a subirse tal cual.

create or replace function public.generar_liquidacion_cliente(
  p_did_cliente bigint, p_tipo_servicio text, p_fecha_inicio date, p_fecha_fin date,
  p_pallets numeric, p_cantidad_correo numeric
)
returns bigint
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_registro_id bigint;
  v_precio_despacho numeric;
  v_precio_deposito numeric;
  v_total_envios numeric; v_cantidad_envios numeric;
  v_total_turbo numeric; v_cantidad_turbo numeric;
  v_total_adicional numeric; v_cantidad_adicional numeric;
  v_total_descuento numeric; v_cantidad_descuento numeric;
  v_total_deposito numeric; v_total_despacho numeric;
  v_monto_total numeric;
begin
  if not public.tiene_permiso_vista('admin') then
    raise exception 'No autorizado a generar liquidaciones.';
  end if;

  select precio_despacho_envio, precio_deposito_pallet into v_precio_despacho, v_precio_deposito
  from public.precios_cliente where did_cliente = p_did_cliente and activo and vigente_hasta is null;

  -- Mismos agrupamientos que totalesDesdeMatriz() (liquidacion-clientes.js) --
  -- Colectas se suma dentro de Adicionales acá también (liquidaciones_clientes
  -- no tiene columna aparte, igual que antes).
  select
    coalesce(sum(monto) filter (where grupo <> 'Extras'), 0),
    coalesce(sum(cantidad) filter (where grupo <> 'Extras'), 0),
    coalesce(sum(monto) filter (where item = 'Turbos'), 0),
    coalesce(sum(cantidad) filter (where item = 'Turbos'), 0),
    coalesce(sum(monto) filter (where item in ('Adicionales', 'Colectas')), 0),
    coalesce(sum(cantidad) filter (where item in ('Adicionales', 'Colectas')), 0),
    -coalesce(sum(monto) filter (where item = 'Descuentos'), 0),
    coalesce(sum(cantidad) filter (where item = 'Descuentos'), 0)
  into
    v_total_envios, v_cantidad_envios, v_total_turbo, v_cantidad_turbo,
    v_total_adicional, v_cantidad_adicional, v_total_descuento, v_cantidad_descuento
  from public.resumen_matriz_liquidacion_cliente(p_did_cliente, p_fecha_inicio, p_fecha_fin);

  v_total_deposito := p_pallets * coalesce(v_precio_deposito, 0);
  v_total_despacho := (v_cantidad_envios + v_cantidad_turbo + p_cantidad_correo) * coalesce(v_precio_despacho, 0);
  v_monto_total := v_total_envios + v_total_turbo + v_total_adicional + v_total_descuento + v_total_deposito + v_total_despacho;

  insert into public.liquidaciones_clientes (
    did_cliente, tipo_servicio, fecha_inicio, fecha_fin, estado,
    cantidad_pallets, cantidad_despacho_correo, precio_despacho_periodo, precio_deposito_periodo,
    total_envios, cantidad_envios, total_turbo, cantidad_turbo, total_adicional, cantidad_adicional,
    total_descuento, cantidad_descuento, total_deposito, total_despacho, monto_a_pagar, generado_en
  ) values (
    p_did_cliente, p_tipo_servicio, p_fecha_inicio, p_fecha_fin, 'generada',
    p_pallets, p_cantidad_correo, v_precio_despacho, v_precio_deposito,
    v_total_envios, v_cantidad_envios, v_total_turbo, v_cantidad_turbo, v_total_adicional, v_cantidad_adicional,
    v_total_descuento, v_cantidad_descuento, v_total_deposito, v_total_despacho, v_monto_total, now()
  )
  on conflict (did_cliente, fecha_inicio, fecha_fin) do update set
    tipo_servicio = excluded.tipo_servicio, estado = excluded.estado,
    cantidad_pallets = excluded.cantidad_pallets, cantidad_despacho_correo = excluded.cantidad_despacho_correo,
    precio_despacho_periodo = excluded.precio_despacho_periodo, precio_deposito_periodo = excluded.precio_deposito_periodo,
    total_envios = excluded.total_envios, cantidad_envios = excluded.cantidad_envios,
    total_turbo = excluded.total_turbo, cantidad_turbo = excluded.cantidad_turbo,
    total_adicional = excluded.total_adicional, cantidad_adicional = excluded.cantidad_adicional,
    total_descuento = excluded.total_descuento, cantidad_descuento = excluded.cantidad_descuento,
    total_deposito = excluded.total_deposito, total_despacho = excluded.total_despacho,
    monto_a_pagar = excluded.monto_a_pagar, generado_en = excluded.generado_en
  returning id into v_registro_id;

  delete from public.liquidacion_cliente_detalle where liquidacion_cliente_id = v_registro_id;
  insert into public.liquidacion_cliente_detalle (liquidacion_cliente_id, did_cliente, grupo, item, cantidad, precio, monto, orden)
  select v_registro_id, p_did_cliente, grupo, item, cantidad, precio, monto, orden
  from public.resumen_matriz_liquidacion_cliente(p_did_cliente, p_fecha_inicio, p_fecha_fin);

  delete from public.liquidacion_cliente_detalle_envio where liquidacion_cliente_id = v_registro_id;
  insert into public.liquidacion_cliente_detalle_envio
    (liquidacion_cliente_id, did_cliente, tipo, fecha, cuenta, direccion, localidad, zona, tamano, monto, id_venta, id_interno, tamano_real)
  select v_registro_id, p_did_cliente, tipo, fecha, cuenta, direccion, localidad, zona, tamano, monto, id_venta, id_interno, tamano_real
  from public.detalle_liquidacion_cliente(p_did_cliente, p_fecha_inicio, p_fecha_fin);

  return v_registro_id;
end;
$function$;

grant execute on function public.generar_liquidacion_cliente(bigint, text, date, date, numeric, numeric) to authenticated;
