-- Pedido del usuario (2026-12-08): muchos clientes nunca cargaron el
-- precio del tamaño "Grande" en precios_cliente_envio (quedó en 0 por
-- default de la columna), lo que hace que varias liquidaciones calculen
-- $0 para envíos grandes. Se revisó producción antes de escribir esto:
--
--   - 204 clientes / 816 filas (los 4 cordones de cada uno) tienen
--     Grande = 0 mientras Pequeño > 0 para el mismo cliente+cordón.
--   - 27 clientes (108 filas) YA tienen un precio de Grande propio,
--     distinto del de Pequeño (ej. GRUPO DISBYTE: Pequeño $3900,
--     Grande $6915 en CABA) — esos NO se tocan, la condición "precio=0"
--     los excluye.
--   - 3 clientes (ALMA BIKES SRL, GRIT, HS BIONATURAL) tienen Pequeño=0
--     también — el update no-opea para ellos (0=0), no son el caso que
--     se quiere arreglar.
--
-- Solo toca el tamaño "Grande"; "Mediano" no fue parte del pedido y se
-- deja como está.

with pequeno as (
  select pce.precios_cliente_id, pce.cordon_id, pce.precio
  from public.precios_cliente_envio pce
  join public.parametros_tamanos_paquete t on t.id = pce.tamano_paquete_id
  where t.nombre = 'Pequeño'
),
grande_id as (
  select id from public.parametros_tamanos_paquete where nombre = 'Grande'
)
update public.precios_cliente_envio pce
set precio = p.precio
from pequeno p, grande_id g
where pce.tamano_paquete_id = g.id
  and pce.precios_cliente_id = p.precios_cliente_id
  and pce.cordon_id = p.cordon_id
  and pce.precio = 0
  and p.precio > 0;
