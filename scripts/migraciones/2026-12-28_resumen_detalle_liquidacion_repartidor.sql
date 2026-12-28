-- Pedido 2026-12-28: Liquidación Repartidores debe quedar "igual a
-- Liquidación Clientes" -- resumen con desglose por cordón (no solo 4
-- totales sueltos) y detalle itemizado con Dirección/Localidad/Zona.
-- Mismo patrón que resumen_matriz_liquidacion_cliente() /
-- detalle_liquidacion_cliente(), adaptado: 3 tamaños (Pequeño/Mediano/
-- Grande, no 2 categorías) y sin Turbos (los repartidores no distinguen
-- envío Turbo -- eso es una tarifa especial de CLIENTE, no de reparto).
-- La forma de fila (grupo,item,cantidad,precio,monto,orden) es IDÉNTICA a
-- la de clientes a propósito: así js/ui/liquidacion-vista.js (tarjetaZona/
-- tarjetaExtras/dibujarTablaResumen, ya exportadas) se puede reusar tal
-- cual para pintar las tarjetas y el PDF de Repartidores, sin duplicar
-- ese código.

create or replace function public.resumen_matriz_liquidacion_repartidor(
  p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date
)
returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_precios_id bigint;
  v_lightdata_id integer;
begin
  select lightdata_id into v_lightdata_id from public.choferes_roster where id = p_chofer_id;
  select id into v_precios_id from public.precios_repartidor where chofer_id = p_chofer_id and activo limit 1;

  return query
  with combos as (
    select co.id as cordon_id, co.nombre as cordon_nombre, co.orden as cordon_orden,
           tp.id as tamano_id, tp.nombre as tamano_nombre, tp.orden as tamano_orden
    from public.parametros_cordones co
    cross join public.parametros_tamanos_paquete tp
    where co.activo
  ),
  envios_agg as (
    select e.cordon_id, e.tamano, count(*) as cantidad
    from public.envios e
    where v_lightdata_id is not null
      and e.chofer_lightdata_id = v_lightdata_id
      and e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin
      and e.cordon_id in (select id from public.parametros_cordones where activo)
    group by e.cordon_id, e.tamano
  )
  select combos.cordon_nombre, combos.tamano_nombre,
         coalesce(ea.cantidad, 0)::numeric,
         pre.precio,
         coalesce(ea.cantidad, 0) * coalesce(pre.precio, 0),
         combos.cordon_orden * 10 + combos.tamano_orden
  from combos
  left join envios_agg ea on ea.cordon_id = combos.cordon_id and ea.tamano = combos.tamano_nombre
  left join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id and pre.tamano_paquete_id = combos.tamano_id and pre.cordon_id = combos.cordon_id

  union all

  -- Cordón nulo/inactivo: solo aparece si tuvo movimiento real, igual
  -- criterio que la versión de clientes.
  select coalesce(co.nombre, 'Sin cordón asignar'), e.tamano,
         count(*)::numeric, max(pre.precio), sum(coalesce(pre.precio, 0)),
         coalesce(co.orden, 99) * 10 + coalesce(tp.orden, 99)
  from public.envios e
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id and pre.tamano_paquete_id = tp.id and pre.cordon_id = e.cordon_id
  where v_lightdata_id is not null
    and e.chofer_lightdata_id = v_lightdata_id
    and e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin
    and (e.cordon_id is null or e.cordon_id not in (select id from public.parametros_cordones where activo))
  group by coalesce(co.nombre, 'Sin cordón asignar'), coalesce(co.orden, 99), e.tamano, coalesce(tp.orden, 99)

  union all

  select 'Extras', 'Colectas', count(*)::numeric, null, coalesce(sum(cd.monto), 0), 901
  from public.colectas_diarias cd
  where cd.chofer_id = p_chofer_id and cd.llego = true and cd.fecha between p_fecha_inicio and p_fecha_fin

  union all

  select 'Extras', 'Adicionales', null, null, coalesce(sum(le.importe) filter (where pte.signo = 'adicional'), 0), 902
  from public.liquidacion_extras_repartidores le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.chofer_id = p_chofer_id and le.fecha between p_fecha_inicio and p_fecha_fin

  union all

  select 'Extras', 'Descuentos', null, null, -coalesce(sum(le.importe) filter (where pte.signo = 'descuento'), 0), 903
  from public.liquidacion_extras_repartidores le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.chofer_id = p_chofer_id and le.fecha between p_fecha_inicio and p_fecha_fin;
end;
$$;

grant execute on function public.resumen_matriz_liquidacion_repartidor(bigint, date, date) to authenticated;

-- Detalle itemizado (una fila por envío/colecta/extra), mismas columnas
-- que pide la pantalla: Fecha/Tipo/Dirección/Localidad/Zona/Tamaño/Monto
-- + id_interno (para el ícono de Opciones -> corregir_cordon_tamano_envio,
-- la MISMA RPC que ya usa Liquidación Clientes -- un envío es de un solo
-- repartidor y un solo cliente a la vez, así que corregir ahí corrige para
-- los dos lados por igual, sin duplicar lógica).
create or replace function public.detalle_liquidacion_repartidor(
  p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date
)
returns table(tipo text, fecha date, direccion text, localidad text, zona text, tamano text, monto numeric, id_interno text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_precios_id bigint;
  v_lightdata_id integer;
begin
  select lightdata_id into v_lightdata_id from public.choferes_roster where id = p_chofer_id;
  select id into v_precios_id from public.precios_repartidor where chofer_id = p_chofer_id and activo limit 1;

  return query
  select 'Envío'::text,
         e.fecha_mercadopacks::date,
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'), e.tamano,
         coalesce(pre.precio, 0),
         e.id_interno
  from public.envios e
  left join public.envios_contacto_destinatario ecd on ecd.id_interno = e.id_interno
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id and pre.tamano_paquete_id = tp.id and pre.cordon_id = e.cordon_id
  where v_lightdata_id is not null
    and e.chofer_lightdata_id = v_lightdata_id
    and e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin

  union all

  select 'Colecta', cd.fecha, null, null, null, null, cd.monto, null
  from public.colectas_diarias cd
  where cd.chofer_id = p_chofer_id and cd.llego = true and cd.fecha between p_fecha_inicio and p_fecha_fin

  union all

  select case when pte.signo = 'descuento' then 'Descuento' else 'Adicional' end,
         le.fecha, pte.nombre, null, null, null,
         case when pte.signo = 'descuento' then -le.importe else le.importe end,
         null
  from public.liquidacion_extras_repartidores le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.chofer_id = p_chofer_id and le.fecha between p_fecha_inicio and p_fecha_fin

  order by 2, 1;
end;
$$;

grant execute on function public.detalle_liquidacion_repartidor(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
