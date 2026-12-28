-- Pedido 2026-12-29 (seguimiento): detalle_liquidacion_repartidor()
-- mostraba cada Colecta DOS VECES. Causa real (confirmada contra
-- producción): la tabla `clientes_colectas` tiene filas duplicadas para el
-- mismo (did_cliente, dirección) -- ej. did_cliente=73 (MIX STORE),
-- dirección "José Cortejarena 3700" tiene los ids 105 y 106, ambos
-- activos. El `left join clientes_colectas cc on cc.did_cliente = ... and
-- cc.direccion = ...` agregado en la migración anterior (2026-12-29, para
-- traer la localidad) multiplicaba cada colecta real por la cantidad de
-- filas que matcheaban en esa tabla -- un fan-out clásico.
-- `clientes_colectas` ya está superada por `clientes_sucursales` (migrada
-- en 2026-12-18e, sin duplicados, con unique constraint efectivo por
-- venir de una migración controlada) -- se saca el join a la tabla vieja
-- por completo en vez de deduplicarlo, ya no hace falta.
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
         cs.localidad,
         null, null, cd.monto, null
  from public.colectas_diarias cd
  left join public.lightdata_clientes lc on lc.did = cd.did_cliente
  left join public.clientes_sucursales cs on cs.did_cliente = cd.did_cliente and cs.direccion = cd.direccion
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
