-- Pedido 2026-12-18: una colecta "extra" con dirección cargada a mano (no
-- registrada en clientes_colectas) no tiene de dónde resolver lat/lng --
-- el mapa de Seguimiento busca la ubicación cruzando
-- `did_cliente+direccion` contra clientes_colectas, y una colecta manual
-- tiene did_cliente=null. Se agrega lat/lng propia (snapshot, igual
-- criterio que el resto de la fila) para que esas colectas sí puedan
-- geocodificarse al cargarlas y mostrar pin.
alter table public.colectas_diarias
  add column if not exists latitud numeric,
  add column if not exists longitud numeric;

notify pgrst, 'reload schema';
