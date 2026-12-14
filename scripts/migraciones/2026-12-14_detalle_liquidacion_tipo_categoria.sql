-- Pedido 2026-12-14: en el Detalle de Liquidación de Clientes (admin y
-- Mis Liquidaciones), el filtro "Tipo" debería mostrar el CONCEPTO
-- general (Envíos/Turbos/Adicionales/Descuentos), pero hoy muestra el
-- nombre puntual del extra que carga el admin en Adicionales (ej.
-- "Fletes", "Descuento por paquete perdido o extraviado") -- porque
-- detalle_liquidacion_cliente() devuelve ese nombre directo en la
-- columna `tipo` para las filas de extras, mezclando categoría y
-- concepto en un solo campo.
--
-- Se separan en 2 columnas: `tipo` pasa a ser SIEMPRE la categoría
-- (Envío/Turbo/Adicional/Descuento -- igual que ya era para Envío/Turbo,
-- ahora también para extras, derivado de parametros_tipos_extra.signo) y
-- se agrega `detalle` (el nombre puntual del extra, null para Envío/
-- Turbo) para que la grilla lo muestre aparte, en su propia columna.
--
-- Cambia la FORMA de la tabla que devuelve la función (se agrega una
-- columna) -- CREATE OR REPLACE no permite eso, hace falta DROP +
-- CREATE. `detalle_liquidacion_cliente_json()` no necesita tocarse: es
-- `select jsonb_agg(t) from detalle_liquidacion_cliente(...)`, adopta
-- cualquier columna nueva sola. Postgres no registra una dependencia
-- dura entre una función SQL y las funciones que llama en su cuerpo, así
-- que el DROP no la rompe.

drop function if exists public.detalle_liquidacion_cliente(bigint, date, date);

create function public.detalle_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(tipo text, fecha date, cuenta text, direccion text, localidad text, zona text, tamano text, monto numeric, id_venta text, id_interno text, tamano_real text, detalle text)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_desde timestamptz;
  v_hasta timestamptz;
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  v_desde := p_fecha_inicio::timestamp at time zone 'America/Argentina/Buenos_Aires';
  v_hasta := (p_fecha_fin + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires';

  return query
  select 'Envío'::text,
         (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pce.precio,
         e.id_venta_ml, e.id_interno, e.tamano,
         null::text
  from public.envios e
  join public.precios_cliente pc on pc.did_cliente = e.did_cliente and pc.activo and pc.vigente_hasta is null
  join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_cliente_envio pce
    on pce.precios_cliente_id = pc.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
  left join public.envios_contacto_destinatario ecd on ecd.id_interno = e.id_interno
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join lateral (
    select lc2.ml_user
    from public.lightdata_cuentas lc2
    where lc2.ml_id_vendedor = e.usuario_ml_id
    order by lc2.actualizado_en desc nulls last, lc2.did desc
    limit 1
  ) lc on true
  where e.did_cliente = p_did_cliente
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
    and coalesce(e.origen, '') <> 'ML TURBO'

  union all

  select 'Turbo',
         (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pc.precio_turbo_envio,
         e.id_venta_ml, e.id_interno, e.tamano,
         null::text
  from public.envios e
  join public.precios_cliente pc on pc.did_cliente = e.did_cliente and pc.activo and pc.vigente_hasta is null
  left join public.envios_contacto_destinatario ecd on ecd.id_interno = e.id_interno
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join lateral (
    select lc2.ml_user
    from public.lightdata_cuentas lc2
    where lc2.ml_id_vendedor = e.usuario_ml_id
    order by lc2.actualizado_en desc nulls last, lc2.did desc
    limit 1
  ) lc on true
  where e.did_cliente = p_did_cliente
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta
    and e.origen = 'ML TURBO'

  union all

  select case when pte.signo = 'descuento' then 'Descuento' else 'Adicional' end,
         le.fecha, null, le.direccion, null, null, null,
         case when pte.signo = 'descuento' then -le.importe else le.importe end,
         null, null, null,
         pte.nombre
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente
    and le.fecha between p_fecha_inicio and p_fecha_fin

  order by 3, 2, 1;
end;
$$;

grant execute on function public.detalle_liquidacion_cliente(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
