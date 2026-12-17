-- Pedido 2026-12-17: nueva pestaña "Colectas · Historial" para ver, por
-- rango de fechas (ej. "la semana"), cuántas colectas se realizaron y el
-- monto total -- hoy esa pregunta no se puede responder sin sumar a mano
-- filas de `colectas_diarias`.
--
-- Regla de carga de datos (CLAUDE.md sección 5): no bajar miles de filas
-- al navegador para calcular un resumen -- este RPC agrega en el
-- servidor (un único resultado con los totales del rango) en vez de que
-- el navegador traiga todas las colectas del período para sumarlas ahí.
-- El detalle fila por fila de la pantalla sigue trayéndose con un select
-- directo (mismo criterio que ya usa `colectas-seguimiento.js` para el
-- día: no hay ningún cálculo agregado ahí, solo un listado filtrado).
--
-- `language sql` sin `security definer`: corre con el rol del que llama
-- (invoker), así que respeta la RLS de `colectas_diarias` tal cual está
-- hoy (select abierto a cualquier `authenticated`, igual que ya explota
-- `colectas-seguimiento.js` con selects directos) -- no hace falta
-- guard ni elevar privilegios para este caso.
create or replace function public.colectas_historial_resumen(
  p_desde date,
  p_hasta date,
  p_chofer_id bigint default null,
  p_did_cliente bigint default null
)
returns table(
  cantidad_total bigint,
  cantidad_realizada bigint,
  cantidad_pendiente bigint,
  monto_total numeric,
  monto_realizado numeric
)
language sql
stable
as $$
  select
    count(*) as cantidad_total,
    count(*) filter (where d.llego) as cantidad_realizada,
    count(*) filter (where not d.llego) as cantidad_pendiente,
    coalesce(sum(d.monto), 0) as monto_total,
    coalesce(sum(d.monto) filter (where d.llego), 0) as monto_realizado
  from public.colectas_diarias d
  where d.fecha between p_desde and p_hasta
    and (p_chofer_id is null or d.chofer_id = p_chofer_id)
    and (p_did_cliente is null or d.did_cliente = p_did_cliente);
$$;

grant execute on function public.colectas_historial_resumen(date, date, bigint, bigint) to authenticated;

notify pgrst, 'reload schema';
