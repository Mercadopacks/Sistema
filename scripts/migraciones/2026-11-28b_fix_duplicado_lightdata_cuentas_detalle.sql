-- Bug real 2026-11-28: en Liquidación Clientes (y Mis Liquidaciones, misma
-- función), el "Total Envíos" del encabezado (de resumen_matriz_liquidacion_
-- cliente) no coincidía con la cantidad de filas del Detalle de abajo (de
-- detalle_liquidacion_cliente) — reportado para Mix Store, período 16→22
-- nov: 4015 vs 4101 (diferencia de 86).
--
-- Causa real (confirmado contra producción, nada que ver con cordones):
-- detalle_liquidacion_cliente() hace `left join public.lightdata_cuentas lc
-- on lc.ml_id_vendedor = e.usuario_ml_id` para mostrar el nombre de la
-- cuenta ML. `lightdata_cuentas` puede tener MÁS DE UNA fila con el mismo
-- ml_id_vendedor (dato real de Lightdata: la misma cuenta de vendedor
-- registrada más de una vez con un `did` interno distinto cada vez —
-- confirmado con un caso real, ml_id_vendedor '1325761132' / "RELOJERIA
-- LINIERS", 2 filas con dids 3183 y 4764, mismo actualizado_en; en total
-- 69 valores de ml_id_vendedor con más de 1 fila en la tabla). El upsert de
-- `sincronizar_clientes_lightdata.py` usa `on_conflict="did"` -- es
-- correcto de su lado, el `did` SÍ es único; el problema es que esta
-- función asumía (sin garantía real) que `ml_id_vendedor` también lo era.
--
-- Con un LEFT JOIN simple, cada envío con un ml_id_vendedor duplicado
-- genera 2 FILAS en el resultado (una por cada fila de lightdata_cuentas
-- que matchea) -- infla no solo el conteo de filas sino también la suma de
-- "Subtotal filtrado" (se confirmó: $21.552.450 con duplicados vs
-- $21.166.850 reales para este cliente/período, una diferencia de
-- $385.600 mostrada de más). El "Monto total a pagar" del encabezado NO
-- está afectado (sale de resumen_matriz_liquidacion_cliente, que no toca
-- lightdata_cuentas) -- el problema es solo visual/de detalle, pero
-- confunde y puede inflar lo que ve un cliente en su propio PDF (que arma
-- su detalle diario a partir de estas mismas filas ya cargadas en
-- pantalla).
--
-- Fix: reemplazar el LEFT JOIN directo por un LEFT JOIN LATERAL que trae
-- como máximo 1 fila por ml_id_vendedor (la más reciente por
-- actualizado_en, desempatando por did descendente) -- mismo criterio en
-- ambas ramas (Envío/Turbo).
--
-- Aprovechado además (pedido del usuario, mismo reporte): la columna
-- "zona" ahora usa `coalesce(co.nombre, 'Sin cordón asignar')` igual que
-- ya hace resumen_matriz_liquidacion_cliente desde el 27/11 -- antes salía
-- NULL (se mostraba como "—" en la grilla) y no había forma de filtrar por
-- ese grupo en el combo de Zona, aunque las tarjetas de resumen ya lo
-- mostraban aparte. El combo de Zona del frontend se actualiza en el mismo
-- commit (js/ui/liquidacion-vista.js) para ofrecer siempre esa opción.

create or replace function public.detalle_liquidacion_cliente(p_did_cliente bigint, p_fecha_inicio date, p_fecha_fin date)
returns table(tipo text, fecha date, cuenta text, direccion text, localidad text, zona text, tamano text, monto numeric, id_venta text, id_interno text, tamano_real text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.puede_ver_envio_de_cliente(p_did_cliente) then
    raise exception 'No autorizado a ver la liquidación de este cliente.';
  end if;

  return query
  select 'Envío'::text, e.fecha_estado::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pce.precio,
         e.id_venta_ml, e.id_interno, e.tamano
  from public.envios e
  join public.precios_cliente pc on pc.did_cliente = e.did_cliente and pc.activo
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
    and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
    and coalesce(e.origen, '') <> 'ML TURBO'

  union all

  select 'Turbo', e.fecha_estado::date,
         coalesce(lc.ml_user, e.usuario_ml_id),
         ecd.direccion, e.localidad, coalesce(co.nombre, 'Sin cordón asignar'),
         case when e.tamano = 'Pequeño' then 'Pequeños' else 'Grandes' end,
         pc.precio_turbo_envio,
         e.id_venta_ml, e.id_interno, e.tamano
  from public.envios e
  join public.precios_cliente pc on pc.did_cliente = e.did_cliente and pc.activo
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
    and e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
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
$$;
grant execute on function public.detalle_liquidacion_cliente(bigint, date, date) to authenticated;

notify pgrst, 'reload schema';
