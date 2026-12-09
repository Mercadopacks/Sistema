-- Pedido 2026-12-09: al abrir el detalle de una liquidación, si un
-- cliente no tuvo envíos de cierto tamaño en algún cordón durante el
-- período, esa fila/tarjeta directamente no aparecía (resumen_matriz_
-- liquidacion_cliente() agrupaba sobre `envios`, que solo tiene filas
-- para combinaciones con movimiento real). El formato debe ser siempre
-- el mismo para todos los clientes: Pequeños/Grandes por cada cordón
-- ACTIVO configurado, en 0 si no hubo movimiento.
--
-- Se arma primero el catálogo completo (cordones activos × 2 categorías
-- de tamaño) y se LEFT JOIN contra los envíos reales y contra
-- precios_cliente_envio (así el precio se ve aunque la cantidad sea 0).
-- Los envíos con un cordón NULO o INACTIVO (no está en el catálogo) se
-- siguen agrupando aparte, igual que la versión anterior — ese caso no
-- es un combo "configurado", no tiene sentido mostrarlo vacío siempre,
-- pero si tiene movimiento real no se pierde.
--
-- Mediano y Grande ya quedan sincronizados (mismo precio) por
-- 2026-12-08_fix_precio_grande_igual_pequeno.sql / 2026-12-08b..., así
-- que tomar el id de tamaño "Grande" para la categoría "Grandes" es
-- correcto.
--
-- Ley del proyecto: esta función es security definer con search_path y
-- el guard puede_ver_envio_de_cliente — se re-especifican los 3 al
-- reemplazarla (ver feedback_security_definer_create_or_replace).

create or replace function public.resumen_matriz_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_precios record;
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  select * into v_precios from public.precios_cliente
  where did_cliente = p_did_cliente and activo and vigente_hasta is null limit 1;

  return query
  with combos as (
    select co.id as cordon_id, co.nombre as cordon_nombre, co.orden as cordon_orden,
           cat.categoria, cat.orden_cat, cat.tamano_id
    from public.parametros_cordones co
    cross join (
      select 'Pequeños' as categoria, 1 as orden_cat, (select id from public.parametros_tamanos_paquete where nombre = 'Pequeño') as tamano_id
      union all
      select 'Grandes', 2, (select id from public.parametros_tamanos_paquete where nombre = 'Grande')
    ) cat
    where co.activo
  ),
  envios_agg as (
    select e.cordon_id,
           case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end as categoria,
           count(*) as cantidad
    from public.envios e
    where e.did_cliente = p_did_cliente
      and e.estado_liquidable is not null
      and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
      and coalesce(e.origen, '') <> 'ML TURBO'
      and e.cordon_id in (select id from public.parametros_cordones where activo)
    group by e.cordon_id, (case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end)
  )
  select combos.cordon_nombre,
         combos.categoria,
         coalesce(ea.cantidad, 0)::numeric,
         pce.precio,
         coalesce(ea.cantidad, 0) * coalesce(pce.precio, 0),
         combos.cordon_orden * 10 + combos.orden_cat
  from combos
  left join envios_agg ea on ea.cordon_id = combos.cordon_id and ea.categoria = combos.categoria
  left join public.precios_cliente_envio pce
    on pce.precios_cliente_id = v_precios.id and pce.tamano_paquete_id = combos.tamano_id and pce.cordon_id = combos.cordon_id

  union all

  -- Cordón nulo o inactivo (no está en el catálogo de arriba): solo
  -- aparece si tuvo movimiento real, igual que antes de este cambio.
  select coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         count(*)::numeric,
         max(pce.precio),
         sum(coalesce(pce.precio, 0)),
         coalesce(co.orden, 99) * 10 + (case when e.tamano = 'Pequeño' then 1 else 2 end)
  from public.envios e
  left join public.parametros_cordones co on co.id = e.cordon_id
  left join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
  left join public.precios_cliente_envio pce
    on pce.precios_cliente_id = v_precios.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
  where e.did_cliente = p_did_cliente
    and e.estado_liquidable is not null
    and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
    and coalesce(e.origen, '') <> 'ML TURBO'
    and (e.cordon_id is null or e.cordon_id not in (select id from public.parametros_cordones where activo))
  group by coalesce(co.nombre, 'Sin cordón asignar'), coalesce(co.orden, 99),
           (case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end),
           (case when e.tamano = 'Pequeño' then 1 else 2 end)

  union all

  select 'Extras', 'Turbos',
         cnt.cantidad::numeric, v_precios.precio_turbo_envio, cnt.cantidad * coalesce(v_precios.precio_turbo_envio, 0),
         900
  from (
    select count(*) as cantidad from public.envios e
    where e.did_cliente = p_did_cliente
      and e.estado_liquidable is not null
      and (e.fecha_estado_liquidable at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
      and e.origen = 'ML TURBO'
  ) cnt

  union all

  select 'Extras', 'Colectas',
         count(*)::numeric, null,
         coalesce(sum(case when pte.signo = 'descuento' then -le.importe else le.importe end), 0),
         901
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and pte.nombre = 'Colectas'

  union all

  select 'Extras', 'Adicionales', null, null,
         coalesce(sum(le.importe) filter (where pte.signo = 'adicional'), 0),
         902
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and pte.signo = 'adicional' and pte.nombre <> 'Colectas'

  union all

  select 'Extras', 'Descuentos', null, null,
         -coalesce(sum(le.importe) filter (where pte.signo = 'descuento'), 0),
         903
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente and le.fecha between p_fecha_inicio and p_fecha_fin
    and pte.signo = 'descuento' and pte.nombre <> 'Colectas'

  order by 6;
end;
$$;

grant execute on function public.resumen_matriz_liquidacion_cliente(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
