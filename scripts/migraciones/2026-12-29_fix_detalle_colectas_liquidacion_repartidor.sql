-- Pedido 2026-12-29: en el detalle de Liquidación Repartidores, las filas
-- de tipo "Colecta" no mostraban ni dirección ni tienda (detalle_
-- liquidacion_repartidor() las devolvía con esas 3 columnas en null a
-- propósito, como placeholder). colectas_diarias SÍ tiene la dirección
-- congelada del día (columna `direccion`, se completa al generar la
-- colecta) -- solo faltaba traerla + el nombre de la tienda (lightdata_
-- clientes.nombre_fantasia, por did_cliente) + la localidad (clientes_
-- sucursales, matcheando por did_cliente + dirección, que es donde vive el
-- catálogo georeferenciado de sucursales desde la migración 2026-12-18e).
-- La grilla de detalle no tiene una columna aparte para "tienda" (el pedido
-- del usuario es Fecha/Tipo/Dirección/Localidad/Zona/Tamaño/Monto/Opciones,
-- igual a Clientes) -- se antepone el nombre de la tienda a la dirección
-- en esa misma columna ("Mix Store - Av. Corrientes 1234"), igual criterio
-- que ya usa Colectas · Seguimiento para el tooltip del mapa.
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

  select 'Colecta', cd.fecha,
         nullif(trim(both ' - ' from coalesce(lc.nombre_fantasia || ' - ', '') || coalesce(cd.direccion, '')), ''),
         coalesce(cs.localidad, cc.localidad),
         null, null, cd.monto, null
  from public.colectas_diarias cd
  left join public.lightdata_clientes lc on lc.did = cd.did_cliente
  left join public.clientes_sucursales cs on cs.did_cliente = cd.did_cliente and cs.direccion = cd.direccion
  left join public.clientes_colectas cc on cc.did_cliente = cd.did_cliente and cc.direccion = cd.direccion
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
