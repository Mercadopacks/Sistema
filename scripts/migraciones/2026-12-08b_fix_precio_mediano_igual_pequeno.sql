-- Seguimiento de 2026-12-08_fix_precio_grande_igual_pequeno.sql.
--
-- La pantalla de Precios por Cliente (js/admin/clientes.js) fusiona
-- "Mediano" y "Grande" en un solo campo visual "Grandes": al GUARDAR
-- escribe el mismo precio en ambos tamano_paquete_id a la vez
-- (precioEnvioCategoria/categoriasCliente, línea ~361), pero al LEER
-- busca primero la fila de "Mediano" y solo si no existe mira "Grande"
-- (líneas 373-379) — como la fila de Mediano siempre existe (precio=0,
-- nunca se tocó), la pantalla mostraba 0 aunque Grande ya tuviera el
-- precio correcto (caso reportado por el usuario con ABELSON).
--
-- Para que la pantalla muestre lo mismo que ya quedó en Grande, hay que
-- igualar también Mediano — así quedan consistentes entre sí, igual que
-- en los 27 clientes que ya tenían el campo "Grandes" cargado desde la
-- UI (ahí Mediano y Grande siempre coinciden).

with pequeno as (
  select pce.precios_cliente_id, pce.cordon_id, pce.precio
  from public.precios_cliente_envio pce
  join public.parametros_tamanos_paquete t on t.id = pce.tamano_paquete_id
  where t.nombre = 'Pequeño'
),
mediano_id as (
  select id from public.parametros_tamanos_paquete where nombre = 'Mediano'
)
update public.precios_cliente_envio pce
set precio = p.precio
from pequeno p, mediano_id m
where pce.tamano_paquete_id = m.id
  and pce.precios_cliente_id = p.precios_cliente_id
  and pce.cordon_id = p.cordon_id
  and pce.precio = 0
  and p.precio > 0;
