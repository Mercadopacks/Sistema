-- Pedido 2026-12-30 (seguimiento): "hay repartidores que no tienen precios
-- cargados pero entregaron paquetes (personal de depósito) y eso tiene que
-- reflejarse también". Confirmado en producción: 43 repartidores con
-- entregas reales esta semana (21-27/12) NO tienen ninguna fila activa en
-- `precios_repartidor` -- 2.341 envíos en total. Como
-- `resumen_liquidacion_repartidores` y `calcular_totales_liquidacion_
-- repartidor` unían contra `precios_repartidor`/`precios_repartidor_envio`
-- con INNER JOIN, esos envíos (y esos repartidores enteros, si no tienen
-- tampoco colectas/extras) desaparecían por completo de la pantalla -- no
-- se veían ni siquiera con $0, directamente no existían en la grilla.
--
-- `resumen_matriz_liquidacion_repartidor` y `detalle_liquidacion_repartidor`
-- YA usaban LEFT JOIN para esto (por eso el detalle de un repartidor
-- puntual sin precio ya mostraba sus envíos en $0) -- esta migración alinea
-- las otras 2 funciones al mismo criterio: todo envío entregado del
-- repartidor cuenta siempre, el precio es un LEFT JOIN que vale 0 si no hay
-- matriz cargada todavía (en vez de hacer desaparecer la entrega entera).

create or replace function public.resumen_liquidacion_repartidores(p_fecha_inicio date, p_fecha_fin date)
 returns table(chofer_id bigint, repartidor text, cantidad_envios bigint, monto_envios numeric, cantidad_colectas bigint, monto_colectas numeric, cantidad_adicional bigint, monto_adicional numeric, cantidad_descuento bigint, monto_descuento numeric, monto_total numeric)
 language sql
 stable
as $function$
  with bounds as (
    select p_fecha_inicio::timestamptz as v_desde, (p_fecha_fin + 1)::timestamptz as v_hasta
  ),
  envios_agg as (
    select cr.id as chofer_id, count(*) as cantidad, coalesce(sum(pre.precio), 0) as monto
    from public.envios e
    cross join bounds b
    join public.choferes_roster cr on cr.lightdata_id = e.chofer_lightdata_id
    left join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
    left join public.precios_repartidor pr on pr.chofer_id = cr.id and pr.activo
    left join public.precios_repartidor_envio pre
      on pre.precios_repartidor_id = pr.id
     and pre.tamano_paquete_id = tp.id
     and pre.cordon_id = e.cordon_id
    where e.estado_liquidable is not null
      and e.fecha_estado_liquidable >= b.v_desde and e.fecha_estado_liquidable < b.v_hasta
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
           count(*) filter (where coalesce(le.signo, pte.signo) = 'adicional') as cant_adic,
           coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'adicional'), 0) as monto_adic,
           count(*) filter (where coalesce(le.signo, pte.signo) = 'descuento') as cant_desc,
           coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'descuento'), 0) as monto_desc
    from public.liquidacion_extras_repartidores le
    left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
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
$function$;

create or replace function public.calcular_totales_liquidacion_repartidor(p_chofer_id bigint, p_fecha_inicio date, p_fecha_fin date)
 returns jsonb
 language plpgsql
 stable
as $function$
declare
  v_precios_id bigint;
  v_lightdata_id integer;
  v_desde timestamptz;
  v_hasta timestamptz;
  v_total_envios numeric := 0;
  v_cantidad_envios integer := 0;
  v_total_colectas numeric := 0;
  v_cantidad_colectas integer := 0;
  v_total_adicional numeric := 0;
  v_cantidad_adicional integer := 0;
  v_total_descuento numeric := 0;
  v_cantidad_descuento integer := 0;
begin
  v_desde := p_fecha_inicio::timestamptz;
  v_hasta := (p_fecha_fin + 1)::timestamptz;

  select lightdata_id into v_lightdata_id from public.choferes_roster where id = p_chofer_id;
  select id into v_precios_id from public.precios_repartidor where chofer_id = p_chofer_id and activo limit 1;

  select coalesce(sum(pre.precio), 0), count(*)
    into v_total_envios, v_cantidad_envios
  from public.envios e
  left join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_repartidor_envio pre
    on pre.precios_repartidor_id = v_precios_id
   and pre.tamano_paquete_id = tp.id
   and pre.cordon_id = e.cordon_id
  where v_lightdata_id is not null
    and e.chofer_lightdata_id = v_lightdata_id
    and e.estado_liquidable is not null
    and e.fecha_estado_liquidable >= v_desde and e.fecha_estado_liquidable < v_hasta;

  select coalesce(sum(cd.monto), 0), count(*)
    into v_total_colectas, v_cantidad_colectas
  from public.colectas_diarias cd
  where cd.chofer_id = p_chofer_id
    and cd.llego = true
    and cd.fecha between p_fecha_inicio and p_fecha_fin;

  select
    coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'adicional'), 0),
    count(*) filter (where coalesce(le.signo, pte.signo) = 'adicional'),
    coalesce(sum(le.importe) filter (where coalesce(le.signo, pte.signo) = 'descuento'), 0),
    count(*) filter (where coalesce(le.signo, pte.signo) = 'descuento')
    into v_total_adicional, v_cantidad_adicional, v_total_descuento, v_cantidad_descuento
  from public.liquidacion_extras_repartidores le
  left join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.chofer_id = p_chofer_id
    and le.fecha between p_fecha_inicio and p_fecha_fin;

  return jsonb_build_object(
    'total_envios', v_total_envios,
    'cantidad_envios', v_cantidad_envios,
    'total_colectas', v_total_colectas,
    'cantidad_colectas', v_cantidad_colectas,
    'total_adicional', v_total_adicional,
    'cantidad_adicional', v_cantidad_adicional,
    'total_descuento', v_total_descuento,
    'cantidad_descuento', v_cantidad_descuento,
    'monto_a_pagar', v_total_envios + v_total_colectas + v_total_adicional - v_total_descuento
  );
end;
$function$;

grant execute on function public.resumen_liquidacion_repartidores(date, date) to authenticated;
grant execute on function public.calcular_totales_liquidacion_repartidor(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
