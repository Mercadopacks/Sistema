# Propuesta técnica: robustecer la sincronización Lightdata → Supabase

**Documento para implementar con Claude**  
**Alcance:** revisar y corregir la ingesta, actualización operativa, `fecha_estado`, reconciliación histórica y confiabilidad de las liquidaciones.  
**Sistema actual:** Python + Supabase, scripts en `scripts/ingesta_lightdata/`.

---

## 1. Objetivo

Corregir la sincronización para que la tabla `envios` represente de forma confiable el estado actual de Lightdata, incluso cuando un envío:

- ingresó a MercadoPacks hace más de 3 días;
- cambia de estado después de varios días;
- se entrega en una semana distinta de la semana en que ingresó;
- ya fue descargado e insertado anteriormente;
- queda fuera de la ventana de actualización en vivo.

La solución debe conservar el funcionamiento que ya sirve, evitar sobrecargar Lightdata y no introducir cambios incompatibles en las liquidaciones u otros módulos.

**No reescribir todo el sistema ni reemplazar scripts funcionales sin demostrar primero la necesidad.** Inspeccionar el código real, identificar dependencias, documentar el comportamiento actual y proponer cambios pequeños, comprobables y reversibles.

---

## 2. Diagnóstico del diseño documentado

El documento actual describe estos procesos:

1. `descargar_lightdata.py`: descarga el export diario filtrado por `Fecha MercadoPacks`.
2. `publicar_supabase.py`: inserta/upsertea el export en `envios`, con conflicto por `id_interno`.
3. `vincular_choferes_envios.py`: cada 10 minutos consulta el listado de los últimos 3 días y actualiza estado y otros datos operativos. Cuando detecta una transición a estado final, consulta el historial/detalle para corregir `fecha_estado`.
4. `backfill_fecha_estado_viejos.py`: diario, busca envíos fuera de la ventana de 3 días y corrige estado/fecha cuando ya llegaron a un estado final.
5. `backfill_fecha_estado_retroactivo.py`: herramienta manual para reparar rangos históricos, usando una consulta masiva por fecha de último movimiento y detalle individual solo para diferencias.

### 2.1 Qué está bien encaminado

- Se separa el alta inicial del refresco operativo.
- Se usa `id_interno` como clave de conflicto para evitar duplicados, sujeto a que sea realmente único y estable.
- El proceso en vivo tiene una ventana acotada porque ampliar la consulta a 5–7 días aparentemente vuelve lento o cuelga el endpoint.
- La fecha real de un estado final se obtiene del detalle/historial, no se infiere de la fecha de ingreso.
- Existe una red de contención diaria para envíos que tardan más de 3 días.
- Existe una herramienta retroactiva con `--dry-run`.
- El RPC por lotes y el `coalesce` evitan borrar `fecha_estado` cuando no se obtuvo una corrección en ese ciclo.

### 2.2 Riesgos y huecos que deben verificarse en el código

**Riesgo A — Los envíos antiguos no finales pueden quedar con el estado desactualizado.**  
El backfill diario descrito consulta tracking para candidatos antiguos, pero la documentación dice que actualiza `estado` + `fecha_estado` cuando el envío ya llegó a un estado final. Si un envío de hace 15 días sigue en tránsito y cambia de “Retirado” a “En planta”, no queda claro que el estado local se actualice. Confirmar este comportamiento en el código. Si se confirma, es una brecha de sincronización para módulos distintos de liquidaciones.

**Riesgo B — El alta inicial podría sobrescribir datos operativos más nuevos con un snapshot viejo.**  
`publicar_supabase.py` hace upsert del export diario, que contiene `estado` y `fecha_estado` tal como estaban cuando se generó el export. Si ese mismo archivo se vuelve a publicar después de que `vincular_choferes_envios.py` actualizó el envío, podría restaurar valores viejos. Verificar:
- si el archivo se vuelve a publicar en cada ejecución;
- qué columnas actualiza el upsert;
- si el export puede ser anterior a la última actualización operativa;
- si hay ejecuciones simultáneas o fuera de orden.

La ingesta inicial no debe poder hacer retroceder columnas operativas con una foto vieja.

**Riesgo C — La ventana de 3 días es una optimización, no una garantía completa.**  
Es válido mantenerla para el refresco rápido, pero la cobertura de todo el ciclo de vida debe depender de una estrategia explícita para los pendientes antiguos, no solo de un backfill que se activa cuando ya están finales.

**Riesgo D — Un estado final y `fecha_estado` deben actualizarse como una misma unidad lógica.**  
Evitar que quede `estado = Entregado` con una `fecha_estado` vieja si falló la consulta de detalle. Registrar explícitamente que la fecha real está pendiente de resolución y reintentarla.

**Riesgo E — No se debe confundir fecha de ingreso con fecha del último movimiento.**  
`fecha_mercadopacks` sirve para localizar el envío en el export histórico; `fecha_estado` representa la fecha del último estado observado/confirmado. Para liquidaciones semanales se debe usar la fecha de entrega confirmada y los estados que la regla comercial considera liquidables.

**Riesgo F — Los procesos concurrentes pueden pisarse.**  
Revisar si los cinco scripts pueden ejecutarse simultáneamente, si usan locks, y si el RPC protege contra escrituras viejas. El resultado debe ser seguro aunque una ejecución se retrase y termine después de otra más nueva.

**Riesgo G — El historial local no es necesariamente el historial completo de Lightdata.**  
Si hoy solo se guarda el estado actual, se puede empezar a registrar cambios desde la implementación, pero no inventar ni reconstruir eventos pasados que no estén disponibles en Lightdata.

---

## 3. Arquitectura objetivo recomendada

Mantener los procesos existentes y asignarles responsabilidades inequívocas:

### A. Ingesta inicial / descubrimiento de nuevos envíos

- Mantener la descarga del export por `Fecha MercadoPacks`.
- Insertar los envíos que no existen.
- Para envíos existentes, actualizar solamente atributos descriptivos o de origen que se haya decidido que el export puede refrescar.
- **No sobrescribir `estado`, `fecha_estado`, `fecha_entrega` ni otros campos operativos con un snapshot diario potencialmente viejo**, salvo que exista una regla de comparación de versión/fecha de origen que demuestre que el dato entrante es más nuevo.
- Mantener el upsert idempotente por `id_interno`.

### B. Refresco rápido en vivo

- Mantener la consulta acotada de últimos 3 días, ya que la documentación indica que ampliar esta ventana puede colgar el endpoint.
- Actualizar los campos operativos que devuelve el listado.
- Detectar cambios de estado y registrar el cambio.
- Cuando se detecte una transición a estado final, pedir el detalle/historial real y resolver la fecha efectiva.
- No marcar como fecha confirmada una fecha inferida si el detalle falla.

### C. Cola de envíos no finalizados (cobertura de ciclo de vida)

Crear o materializar una lista de trabajo de envíos que todavía no llegaron a un estado final. Esta es la mejora principal.

Campos sugeridos (adaptar al esquema existente; no duplicar información innecesariamente):

- `envio_id` / `id_interno` (clave única).
- `fecha_mercadopacks`.
- `estado_actual`.
- `ultima_revision_lightdata_at`.
- `proxima_revision_at`.
- `intentos_revision`.
- `ultimo_error_revision`.
- `requiere_fecha_estado_detalle` (boolean).
- `fecha_estado_verificada_at`.
- `sync_status` (por ejemplo: `pending`, `in_progress`, `synced`, `retry`, `error`).

Reglas:

1. Todo envío nuevo no final entra en la cola.
2. Todo envío que siga no final permanece en la cola aunque tenga semanas de antigüedad.
3. Cuando cambia a otro estado no final, actualizar el estado y conservarlo en la cola.
4. Cuando llega a un estado final, resolver la fecha efectiva mediante el detalle de Lightdata.
5. Una vez confirmado el estado final y su fecha, quitarlo de la revisión frecuente.
6. Si falla la consulta, programar reintento con backoff y dejar trazabilidad; no descartarlo.
7. Permitir reabrir/reencolar si se descubre una inconsistencia. Aunque el documento actual dice que los estados finales son definitivos, conservar una vía de reparación administrativa.

**Importante sobre la forma de consultar:** no asumir que Lightdata permite consultar por `id_interno` en lote. Inspeccionar los parámetros reales del endpoint. Si solo permite buscar por fecha de ingreso, agrupar los pendientes por día/semana de `fecha_mercadopacks` y consultar el rango mínimo necesario, respetando los límites medidos del endpoint. Si existe un endpoint de tracking individual, usarlo solo para los candidatos que lo requieran.

### D. Backfill diario de seguridad

- Mantener el backfill como red de contención.
- Debe cubrir tanto los pendientes antiguos como los registros con `fecha_estado` aún no verificada.
- El proceso no debe limitarse a corregir únicamente los envíos que ya llegaron a estado final si también se necesita mantener el estado operativo actual de los no finales.
- Evitar consultar repetidamente todo el universo antiguo en cada corrida. Priorizar por `proxima_revision_at`, lotes y antigüedad del último intento.
- El backfill debe ser reanudable: si falla en la mitad, la próxima ejecución continúa sin perder progreso.

### E. Reparación histórica manual

- Conservar `backfill_fecha_estado_retroactivo.py` y `--dry-run`.
- Mantener el modo de comparación masiva para identificar diferencias y consultar detalle individual solo cuando sea necesario.
- Agregar resumen de resultados: candidatos, coincidencias, diferencias, corregidos, fallidos y omitidos.
- No alterar la regla comercial de liquidación ni ampliar el conjunto de estados liquidables sin autorización.

---

## 4. Reglas de datos y consistencia

### 4.1 Identidad e idempotencia

- Confirmar que `id_interno` identifica un único envío durante toda su vida.
- Debe existir una restricción UNIQUE en Supabase para esa clave.
- Las escrituras deben ser idempotentes: repetir un lote no crea duplicados ni eventos duplicados.
- No usar tracking o DID como clave primaria sin verificar su unicidad y estabilidad.

### 4.2 Actualización sin regresión

Establecer una única política de precedencia para los campos operativos:

- Un dato operativo obtenido del listado en vivo o del detalle de Lightdata prevalece sobre un export diario viejo.
- Un dato entrante solo puede reemplazar al local si se sabe que es igual o más reciente, o si la operación es una corrección explícita.
- No comparar fechas como texto; normalizar zona horaria y formato.
- Si Lightdata no proporciona una marca de modificación fiable, no inventar una. Usar la fecha/hora de observación local y la fuente del dato para trazabilidad.

### 4.3 Estado y fecha del estado

- Mantener `fecha_estado` como fecha/hora del último movimiento confirmado por Lightdata.
- Si el envío está en estado final, obtener la fecha real del historial/detalle.
- Si el detalle no responde, mantener la fecha previa pero marcarla como no verificada/pendiente; no presentarla como fecha de entrega confirmada.
- Para estados finales entregados, guardar una `fecha_entrega` derivada de la fecha real confirmada, si el esquema y los módulos existentes lo permiten.
- No derivar `fecha_entrega` de la fecha de ingreso.
- Si `fecha_estado` solo tiene precisión de fecha y no hora, documentar esa limitación y mantener consistente la zona horaria de Argentina.

### 4.4 Estados finales vs estados liquidables

No mezclar estos dos conceptos.

El documento actual considera finales:
- Entregado
- Entregado 2da visita
- Cancelado
- Devuelto al cliente
- Rechazado por el comprador

La regla indicada para la liquidación semanal considera liquidables:
- Entregado
- Entregado 2da visita

Implementar dos conjuntos explícitos y configurables:
- `ESTADOS_FINALES`: dejan de requerir refresco frecuente una vez confirmados.
- `ESTADOS_LIQUIDABLES`: participan en la liquidación según la regla comercial.

No cambiar esos conjuntos sin revisar las reglas de negocio y pruebas existentes.

### 4.5 Historial de cambios

Agregar una tabla de eventos solo si no existe ya una solución equivalente. Propuesta de columnas:

- `id`
- `id_interno`
- `estado_anterior`
- `estado_nuevo`
- `fecha_estado_origen`
- `observado_en`
- `fuente` (`export`, `listado_live`, `tracking`, `detalle`)
- `payload_hash` o identificador de ejecución, si resulta útil.

Insertar un evento cuando el estado cambie realmente, no en cada polling. Agregar una restricción que evite duplicar el mismo evento si se reejecuta un lote. No afirmar que este historial reconstruye cambios previos a la fecha de implementación.

---

## 5. Validación de liquidaciones

Antes de liquidar una semana:

1. Definir el período con límites explícitos y consistentes (inicio inclusivo, fin exclusivo recomendado para timestamps).
2. Seleccionar por estado liquidable y fecha de entrega/estado final confirmada, según la regla vigente del producto.
3. Verificar que los registros candidatos no tengan `fecha_estado` pendiente de verificación.
4. Revisar si hay envíos no finales ingresados en períodos anteriores que puedan cambiar y afectar módulos operativos. No incluirlos en la liquidación hasta que cumplan la regla de estado liquidable.
5. Ejecutar una reconciliación del universo relevante si existe una forma fiable de comparar con Lightdata.
6. Mostrar un estado de validación y las diferencias; no declarar una liquidación completa si hay errores o períodos sin consultar.

No bloquear automáticamente toda la operación por una caída temporal del servicio externo: permitir una excepción explícita, autorizada y auditada si el negocio decide liquidar con datos no validados.

Guardar en la liquidación un snapshot de los envíos incluidos y los importes calculados, para que una sincronización posterior no cambie silenciosamente una liquidación ya cerrada. Cualquier ajuste posterior debe ser una rectificación trazable, no una modificación invisible del histórico.

---

## 6. Observabilidad y operación

Crear un registro de ejecuciones de sincronización, o reutilizar uno existente:

- `run_id`
- nombre del proceso
- inicio y fin
- período consultado
- cantidad recibida
- insertados
- actualizados
- sin cambios
- diferencias de estado
- fechas de estado resueltas
- errores y reintentos
- estado final (`success`, `partial`, `failed`).

Agregar alertas para:
- última sincronización exitosa demasiado antigua;
- errores consecutivos de Lightdata;
- pendientes antiguos sin revisar;
- envíos finales sin fecha real confirmada;
- diferencias entre la consulta masiva y Supabase;
- ejecución duplicada o bloqueada.

Usar lotes y límites conservadores. Respetar los tiempos de respuesta y límites del endpoint de Lightdata. No paralelizar agresivamente consultas individuales.

---

## 7. Plan de implementación seguro

### Fase 0 — Auditoría obligatoria, sin modificar código

Claude debe inspeccionar los cinco scripts, workflows, cron, RPC SQL, esquema de Supabase y consultas de liquidación. Entregar una matriz:

| Proceso | Qué consulta | Qué columnas escribe | Frecuencia | Riesgo de regresión |
|---|---|---|---|---|

Confirmar especialmente:
- si `publicar_supabase.py` puede pisar estado/fecha más nuevos;
- si el backfill viejo refresca estados no finales;
- cómo se identifica la franja de borde de la ventana de 3 días;
- si el detalle devuelve la fecha del cambio final correcto;
- si hay ejecuciones simultáneas;
- si el RPC es atómico y evita escrituras viejas;
- si `fecha_estado` y `fecha_mercadopacks` se interpretan con la misma zona horaria.

**No implementar hasta presentar los hallazgos y el plan de cambios.**

### Fase 1 — Pruebas y protección

Crear pruebas con casos representativos:

1. Envío nuevo no final.
2. Envío existente que cambia de no final a otro no final.
3. Envío de más de 3 días que cambia de no final a no final.
4. Envío de más de 3 días que pasa a Entregado.
5. Transición a Entregado cuyo endpoint de detalle falla.
6. Reejecución del mismo lote.
7. Export viejo recibido después de una actualización live.
8. Dos procesos que intentan actualizar el mismo envío.
9. Envío final no liquidable (por ejemplo, Cancelado).
10. Envío Entregado 2da visita que debe incluirse en la liquidación.

### Fase 2 — Correcciones mínimas

Prioridad sugerida:

1. Impedir que el export inicial sobrescriba datos operativos más nuevos.
2. Asegurar la actualización de estados de pendientes antiguos, no solamente su fecha al llegar a final.
3. Mantener una cola/agenda de pendientes con reintentos.
4. Garantizar que estado final y fecha efectiva se validen juntos.
5. Agregar historial de cambios y métricas si no existen equivalentes.

### Fase 3 — Backfill y conciliación

- Ejecutar primero en `--dry-run`.
- Comparar conteos y muestras con Lightdata.
- Procesar por períodos y lotes.
- Registrar resultados y permitir reanudar.
- No hacer una actualización masiva irreversible sin backup y aprobación.

### Fase 4 — Despliegue gradual

- Desplegar primero en entorno de prueba o sobre un rango acotado.
- Comparar los resultados con el proceso actual.
- Activar la nueva lógica sin retirar inmediatamente los procesos anteriores.
- Monitorear errores, duración y diferencias.
- Retirar código viejo solo después de verificar equivalencia y estabilidad.

---

## 8. Criterios de aceptación

La corrección se considera terminada cuando:

- Un envío ingresado hace 10, 20 o más días puede actualizar su estado al cambiar en Lightdata.
- Un envío no final antiguo sigue siendo revisado y no queda congelado por salir de la ventana live.
- Un envío que pasa a Entregado obtiene la fecha real del movimiento desde el detalle de Lightdata.
- Un fallo al consultar el detalle no genera una fecha de entrega falsa ni se pierde el reintento.
- Reprocesar el mismo export o lote no duplica envíos ni eventos.
- Un export viejo no revierte un estado operativo más reciente.
- Las liquidaciones semanales usan exclusivamente los estados liquidables definidos por negocio y la fecha de entrega confirmada.
- Se puede saber cuándo se consultó cada envío, qué proceso lo actualizó y si quedan pendientes.
- Los procesos pueden reanudarse después de fallas.
- La carga sobre Lightdata permanece dentro de límites medidos y aceptables.

---

## 9. Instrucciones obligatorias para Claude

1. Actuá como arquitecto de software y responsable técnico senior, pero respetá la arquitectura y convenciones existentes.
2. Primero leé el código real y el SQL relacionado. Este documento describe el comportamiento esperado/observado, pero el código es la fuente para confirmar qué sucede hoy.
3. No supongas nombres de columnas, funciones, endpoints ni parámetros: verificá todo en el repositorio.
4. No reemplaces el endpoint de listado por el de tracking ni hagas consultas masivas nuevas sin medirlas y probarlas.
5. No aumentes la ventana live de 3 días sin una prueba de carga que demuestre que Lightdata lo soporta.
6. No hagas refactors amplios ni renombres innecesarios.
7. Antes de modificar, presentá hallazgos, archivos afectados, migraciones SQL necesarias, riesgos y plan de rollback.
8. Preservá las reglas comerciales existentes, especialmente la diferencia entre estados finales y estados liquidables.
9. Toda migración debe ser compatible con los datos existentes y tener una estrategia de rollback.
10. Agregá pruebas automatizadas o, si el repositorio no tiene framework de pruebas, scripts de validación reproducibles.
11. No elimines ni desactives procesos existentes hasta que la nueva solución haya sido validada en producción.
12. Al finalizar, entregá resumen de cambios, archivos modificados, SQL ejecutado, pruebas realizadas, resultados, limitaciones conocidas y pasos de despliegue.

**Primera tarea:** realizar únicamente la auditoría de la Fase 0 y devolver el diagnóstico del código real. No modificar archivos todavía.
