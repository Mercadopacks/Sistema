-- Pedido 2026-12-28: "Colectas · Seguimiento" tarda 15+ segundos en cargar.
-- Causa real: cada carga de pantalla llama a cargarColectadoLightdata()
-- (js/pantallas/colectas-seguimiento.js), que filtra
-- envios.fecha_colecta por el día -- columna sin índice, así que cada
-- carga hacía un Seq Scan completo de la tabla envios (medido en
-- producción: 2.8-9s solo esa consulta, según cuánto estuviera cacheado).
-- Con el índice, la misma consulta baja a ~3ms (medido con ROLLBACK).
create index if not exists envios_fecha_colecta_idx
  on public.envios (fecha_colecta)
  where fecha_colecta is not null;
