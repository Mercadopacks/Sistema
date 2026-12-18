-- Pedido 2026-12-18: en tiendas de alto volumen (caso real: Mix Store) el
-- retiro no lo escanea el chofer asignado a la colecta, sino una persona
-- fija en el local que escanea todos los pedidos que van saliendo durante
-- el día. El estado "Colectado" (ver colectas-seguimiento.js,
-- marcarColectadoPorLightdata) cruza `envios.chofer_lightdata_id` contra
-- el chofer de la colecta para no confundir 2 choferes en el mismo punto
-- y horario -- pero ese cruce rompe justo para estas tiendas, porque el
-- chofer que figura en lightdata es la persona del local, no el que
-- retira físicamente.
--
-- Esta columna se marca por colecta (clientes_colectas) y se congela en
-- el snapshot diario (colectas_diarias) igual que dirección/turno/hora --
-- cuando está en true, el cruce de "Colectado" se hace solo por
-- tienda+ventana horaria, sin exigir coincidencia de chofer.
alter table public.clientes_colectas
  add column if not exists escaneo_en_sitio boolean not null default false;

alter table public.colectas_diarias
  add column if not exists escaneo_en_sitio boolean not null default false;

notify pgrst, 'reload schema';
