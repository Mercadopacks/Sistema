-- ETAPA 1 (plan Fase 0.2, aprobado 2026-12-07): fix de zona horaria en las
-- 3 funciones de liquidación + cierre del grant PUBLIC sobre el RPC
-- historico_lote.
--
-- QUÉ MODIFICA:
--   1. resumen_liquidacion_clientes, resumen_matriz_liquidacion_cliente,
--      detalle_liquidacion_cliente: cada comparación `e.fecha_estado::date
--      between p_fecha_inicio and p_fecha_fin` pasa a convertir primero a
--      hora de Argentina (`at time zone 'America/Argentina/Buenos_Aires'`)
--      antes de truncar a fecha -- hoy usa la timezone de la SESIÓN (UTC,
--      confirmado contra pg_settings/pg_roles, no hay ningún override en
--      ningún nivel), lo que corre el límite de cada semana en 3 horas.
--      En detalle_liquidacion_cliente TAMBIÉN se corrige la columna
--      `fecha` que se muestra en pantalla (select list), no solo el
--      filtro -- debe mostrar la misma fecha ART que se usó para incluirla.
--   2. actualizar_envio_lightdata_historico_lote: revoca el EXECUTE que
--      había quedado abierto a PUBLIC por un descuido en su migración
--      original (su gemela _vivo_lote sí lo revoca). No explotable hoy
--      (authenticated/anon no tienen UPDATE sobre envios), pero se cierra
--      por buena práctica.
--
-- NO TOCA: la regla comercial de qué estados son liquidables (sigue
-- siendo exactamente 'ENTREGADO'/'ENTREGADO 2DA VISITA', sin cambios), ni
-- el tipo de dato de fecha_estado (sigue timestamptz), ni los parámetros
-- de las 3 funciones (siguen recibiendo p_fecha_inicio/p_fecha_fin como
-- `date` puro, sin cambios de firma) ni ninguna otra lógica de cálculo de
-- precio/monto.
--
-- CÓMO REVERTIR: un `create or replace function` reemplaza la función
-- completa -- revertir es volver a correr la definición ANTERIOR exacta
-- (ver abajo de cada bloque, comentada, tal como estaba en producción
-- antes de esta migración) + `grant execute ... to public` para el punto 2
-- si se quisiera deshacer también eso (no recomendado, pero documentado).

-- ============================================================
-- 1. resumen_liquidacion_clientes
-- ============================================================
-- Definición ANTERIOR (para revertir si hiciera falta): igual a la de
-- abajo pero con `e.fecha_estado::date` en los 2 lugares donde ahora dice
-- `(e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date`.

create or replace function public.resumen_liquidacion_clientes(p_tipo_servicio text, p_fecha_inicio date, p_fecha_fin date)
 returns table(did_cliente bigint, cantidad_envios integer, monto_estimado numeric)
 language sql
 stable
as $function$
  with precios as (
    select * from public.precios_cliente where tipo_servicio = p_tipo_servicio and activo and vigente_hasta is null
  ),
  envios_normales as (
    select e.did_cliente, count(*) as cantidad, coalesce(sum(pce.precio), 0) as total
    from public.envios e
    join precios pc on pc.did_cliente = e.did_cliente
    join public.parametros_tamanos_paquete tp on tp.nombre = e.tamano
    left join public.precios_cliente_envio pce
      on pce.precios_cliente_id = pc.id and pce.tamano_paquete_id = tp.id and pce.cordon_id = e.cordon_id
    where upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
      and (e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
      and coalesce(e.origen, '') <> 'ML TURBO'
    group by e.did_cliente
  ),
  turbo as (
    select e.did_cliente, count(*) as cantidad
    from public.envios e
    join precios pc on pc.did_cliente = e.did_cliente
    where upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
      and (e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
      and e.origen = 'ML TURBO'
    group by e.did_cliente
  ),
  extras as (
    select le.did_cliente,
      coalesce(sum(le.importe) filter (where pte.signo = 'adicional'), 0) as adicional,
      coalesce(sum(le.importe) filter (where pte.signo = 'descuento'), 0) as descuento
    from public.liquidacion_extras_clientes le
    join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
    where le.fecha between p_fecha_inicio and p_fecha_fin
    group by le.did_cliente
  )
  select
    pc.did_cliente,
    (coalesce(en.cantidad, 0) + coalesce(tb.cantidad, 0))::int as cantidad_envios,
    coalesce(en.total, 0)
      + coalesce(tb.cantidad, 0) * coalesce(pc.precio_turbo_envio, 0)
      + coalesce(ex.adicional, 0) - coalesce(ex.descuento, 0)
      + case when pc.tipo_servicio = 'fulfillment'
             then (coalesce(en.cantidad, 0) + coalesce(tb.cantidad, 0)) * coalesce(pc.precio_despacho_envio, 0)
             else 0 end
      as monto_estimado
  from precios pc
  left join envios_normales en on en.did_cliente = pc.did_cliente
  left join turbo tb on tb.did_cliente = pc.did_cliente
  left join extras ex on ex.did_cliente = pc.did_cliente;
$function$;

-- ============================================================
-- 2. resumen_matriz_liquidacion_cliente
-- ============================================================

create or replace function public.resumen_matriz_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(grupo text, item text, cantidad numeric, precio numeric, monto numeric, orden integer)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_precios record;
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  select * into v_precios from public.precios_cliente
  where did_cliente = p_did_cliente and activo and vigente_hasta is null limit 1;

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
    and (e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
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
      and (e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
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
$function$;

-- ============================================================
-- 3. detalle_liquidacion_cliente
--    (acá también se corrige la columna `fecha` MOSTRADA, no solo el
--    filtro -- en las 2 ramas "Envío"/"Turbo")
-- ============================================================

create or replace function public.detalle_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
 returns table(tipo text, fecha date, cuenta text, direccion text, localidad text, zona text, tamano text, monto numeric, id_venta text, id_interno text, tamano_real text)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  return query
  select 'Envío'::text,
         (e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pce.precio,
         e.id_venta_ml, e.id_interno, e.tamano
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
    and upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
    and (e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
    and coalesce(e.origen, '') <> 'ML TURBO'

  union all

  select 'Turbo',
         (e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pc.precio_turbo_envio,
         e.id_venta_ml, e.id_interno, e.tamano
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
    and upper(e.estado) in ('ENTREGADO', 'ENTREGADO 2DA VISITA')
    and (e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date between p_fecha_inicio and p_fecha_fin
    and e.origen = 'ML TURBO'

  union all

  select pte.nombre, le.fecha, null, le.direccion, null, null, null,
         case when pte.signo = 'descuento' then -le.importe else le.importe end,
         null, null, null
  from public.liquidacion_extras_clientes le
  join public.parametros_tipos_extra pte on pte.id = le.tipo_extra_id
  where le.did_cliente = p_did_cliente
    and le.fecha between p_fecha_inicio and p_fecha_fin

  order by 3, 2, 1;
end;
$function$;

-- ============================================================
-- 4. Grant: cerrar el EXECUTE abierto a PUBLIC
-- ============================================================
-- Rollback de este punto puntual (no recomendado): `grant execute on
-- function public.actualizar_envio_lightdata_historico_lote(jsonb) to public;`

revoke execute on function public.actualizar_envio_lightdata_historico_lote(jsonb) from public;
