-- Bug real 2026-11-28: segunda recaída del mismo bug de 2026-11-26 (ver
-- 2026-11-26_fix_resumen_security_definer.sql). La migración del día
-- siguiente, 2026-11-27_liquidacion_sin_cordon_editable.sql, volvió a
-- recrear resumen_matriz_liquidacion_cliente() con un "create or replace"
-- que otra vez NO incluía "security definer" ni el guard de autorización
-- -- un CREATE OR REPLACE pisa TODOS los atributos de la función, no solo
-- el cuerpo, así que cada vez que se reescribe esta función hay que volver
-- a poner "security definer" + "set search_path" + el guard a mano, no
-- alcanza con copiar el cuerpo de la versión anterior.
--
-- Síntoma reportado: en "Mis Liquidaciones", un cliente veía la cantidad
-- de paquetes bien pero precio/monto en $0 en TODAS las tarjetas de zona
-- (CABA/GBA1/GBA2/GBA3), con el aviso de "N paquetes figuran con tarifa
-- $0,00" -- mientras el Detalle de abajo (detalle_liquidacion_cliente,
-- que SÍ tiene security definer) mostraba los montos reales. Causa: sin
-- security definer, la función corre con los permisos del cliente que la
-- invoca, y precios_cliente/precios_cliente_envio tienen RLS restringida
-- a admin (2026-11-20c_precios_por_cliente.sql) -- el join contra esas
-- tablas le devuelve 0 filas por RLS, aunque sí pueda ver sus propios
-- envíos (por eso la cantidad salía bien).
--
-- Mismo cuerpo que dejó 2026-11-27_liquidacion_sin_cordon_editable.sql
-- (FROM envíos, LEFT JOIN cordón/precio, grupo "Sin cordón asignar"),
-- solo se repone el modificador de seguridad + el guard.

create or replace function public.resumen_matriz_liquidacion_cliente(
  p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date
)
returns table (grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_precios record;
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  select * into v_precios from public.precios_cliente where did_cliente = p_did_cliente and activo limit 1;

  return query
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
    and upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
    and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
    and coalesce(e.origen, '') <> 'ML TURBO'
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
      and upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
      and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
      and e.origen = 'ML TURBO'
  ) cnt

  union all

  -- Colectas: ítem cargado a mano en liquidacion_extras_clientes (igual
  -- que Adicionales/Descuentos), nunca calculado a partir de fechas de
  -- envíos.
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
