-- Seguimiento 2026-12-27: al armar la pantalla de Liquidación
-- Repartidores (js/pantallas/liquidacion-repartidores.js) se vio que la
-- grilla de "repartidores pendientes de esta semana" no puede llamar a
-- calcular_totales_liquidacion_repartidor() una vez por repartidor (sería
-- ~270 ida y vueltas de red por semana) -- mismo problema que ya resolvió
-- resumen_liquidacion_clientes() para Liquidación Clientes (1 sola
-- consulta agregada para TODOS los repartidores de la semana elegida).
create or replace function public.resumen_liquidacion_repartidores(p_fecha_inicio date, p_fecha_fin date)
returns table(
  chofer_id bigint,
  repartidor text,
  cantidad_envios bigint,
  monto_envios numeric,
  cantidad_colectas bigint,
  monto_colectas numeric,
  cantidad_adicional bigint,
  monto_adicional numeric,
  cantidad_descuento bigint,
  monto_descuento numeric,
  monto_total numeric
)
language sql
stable
as $$
  with envios_agg as (
    select cr.id as chofer_id, count(*) as cantidad, coalesce(sum(pre.precio), 0) as monto
    from public.envios e
    join public.choferes_roster cr on cr.lightdata_id = e.chofer_lightdata_id
    join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
    join public.precios_repartidor pr on pr.chofer_id = cr.id and pr.activo
    join public.precios_repartidor_envio pre
      on pre.precios_repartidor_id = pr.id
     and pre.tamano_paquete_id = tp.id
     and pre.cordon_id = e.cordon_id
    where e.fecha_mercadopacks::date between p_fecha_inicio and p_fecha_fin
    group by cr.id
  ),
  colectas_agg as (
    select cd.chofer_id, count(*) as cantidad, coalesce(sum(cd.monto), 0) as monto
    from public.colectas_diarias cd
    where cd.llego = true and cd.fecha between p_fecha_inicio and p_fecha_fin
    group by cd.chofer_id
  ),
  extras_agg as (
    select le.chofer_id,
           count(*) filter (where pte.signo = 'adicional') as cant_adic,
           coalesce(sum(le.importe) filter (where pte.signo = 'adicional'), 0) as monto_adic,
           count(*) filter (where pte.signo = 'descuento') as cant_desc,
           coalesce(sum(le.importe) filter (where pte.signo = 'descuento'), 0) as monto_desc
    from public.liquidacion_extras_repartidores le
    join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
    where le.fecha between p_fecha_inicio and p_fecha_fin
    group by le.chofer_id
  ),
  choferes_relevantes as (
    select chofer_id from envios_agg
    union select chofer_id from colectas_agg
    union select chofer_id from extras_agg
  )
  select
    cr.id,
    cr.nombre,
    coalesce(ea.cantidad, 0), coalesce(ea.monto, 0),
    coalesce(ca.cantidad, 0), coalesce(ca.monto, 0),
    coalesce(xa.cant_adic, 0), coalesce(xa.monto_adic, 0),
    coalesce(xa.cant_desc, 0), coalesce(xa.monto_desc, 0),
    coalesce(ea.monto, 0) + coalesce(ca.monto, 0) + coalesce(xa.monto_adic, 0) - coalesce(xa.monto_desc, 0)
  from choferes_relevantes cr0
  join public.choferes_roster cr on cr.id = cr0.chofer_id
  left join envios_agg ea on ea.chofer_id = cr.id
  left join colectas_agg ca on ca.chofer_id = cr.id
  left join extras_agg xa on xa.chofer_id = cr.id;
$$;
grant execute on function public.resumen_liquidacion_repartidores(date, date) to authenticated;

notify pgrst, 'reload schema';
