-- Pedido 2026-12-01: acceso granular DENTRO de Configuración — antes era
-- todo o nada con la vista "admin" (un usuario con Configuración
-- habilitada veía los 14 sub-módulos: Repartidores, Vehículos, Zonas,
-- Turnos, Localidades, Tamaños de paquete, Cordones, Tipos de
-- extra/descuento, Umbrales de alerta, Fallidos y Cambios (mapeo),
-- Sectores, Clientes, Liquidaciones Vinculadas, Vistas, Usuarios). Mismo
-- patrón ya usado para separar "Adicionales (Clientes)" de "Adicionales
-- (Repartidores)" (2026-11-23): cada sub-módulo pasa a ser su propia
-- clave en VISTAS_DISPONIBLES (js/core/sesion.js), asignable
-- individualmente en "Vistas permitidas" (Usuarios). "admin" sigue
-- siendo el gate de afuera — sin él no se ve ni el ítem de Configuración
-- en el sidebar ni nada de su submenú.

-- 1) Sembrar parametros_vistas para las 14 claves nuevas.
-- `visible_para_administrativos = true` (a diferencia de "admin", que
-- hoy es `false`) -- bug real encontrado al verificar: copiar el valor
-- de "admin" bloqueaba asignar CUALQUIERA de estos sub-módulos a un
-- usuario administrativo nuevo desde el picker "Vistas permitidas"
-- (Usuarios), justo lo contrario del pedido ("necesito que ciertos
-- usuarios tengan acceso a Configuración pero no a todas las
-- opciones"). `visible_para_clientes`/`visible_para_repartidores` sí
-- quedan en `false`, igual que "admin" -- Configuración no aplica a
-- esos roles.
insert into public.parametros_vistas (clave, label, visible_para_administrativos, visible_para_clientes, visible_para_repartidores)
values
  ('admin-choferes', 'Configuración · Repartidores', true, false, false),
  ('admin-vehiculos', 'Configuración · Vehículos', true, false, false),
  ('admin-zonas', 'Configuración · Zonas', true, false, false),
  ('admin-turnos', 'Configuración · Turnos', true, false, false),
  ('admin-localidades', 'Configuración · Localidades', true, false, false),
  ('admin-tamanos-paquete', 'Configuración · Tamaños de paquete', true, false, false),
  ('admin-cordones', 'Configuración · Cordones', true, false, false),
  ('admin-tipos-extra', 'Configuración · Tipos de extra/descuento', true, false, false),
  ('admin-alertas', 'Configuración · Umbrales de alerta', true, false, false),
  ('admin-fallidos', 'Configuración · Fallidos y Cambios', true, false, false),
  ('admin-sectores', 'Configuración · Sectores', true, false, false),
  ('admin-clientes', 'Configuración · Clientes', true, false, false),
  ('admin-relaciones-clientes', 'Configuración · Liquidaciones Vinculadas', true, false, false),
  ('admin-vistas', 'Configuración · Vistas', true, false, false),
  ('admin-usuarios', 'Configuración · Usuarios', true, false, false)
on conflict (clave) do update set visible_para_administrativos = excluded.visible_para_administrativos;

-- 2) Backfill: cualquier perfil que YA tenía "admin" en vistas_permitidas
-- (acceso completo a Configuración bajo el modelo viejo) recibe también
-- las 14 claves nuevas, para que nadie pierda acceso a un sub-módulo que
-- ya podía ver el día de ayer. De acá en adelante, "Vistas permitidas"
-- puede asignar un subconjunto puntual a usuarios nuevos o re-editados.
update public.perfiles_usuario
set vistas_permitidas = (
  select array(select distinct unnest(
    vistas_permitidas || array[
      'admin-choferes','admin-vehiculos','admin-zonas','admin-turnos',
      'admin-localidades','admin-tamanos-paquete','admin-cordones',
      'admin-tipos-extra','admin-alertas','admin-fallidos','admin-sectores',
      'admin-clientes','admin-relaciones-clientes','admin-vistas','admin-usuarios'
    ]::text[]
  ))
)
where vistas_permitidas @> array['admin']::text[];
