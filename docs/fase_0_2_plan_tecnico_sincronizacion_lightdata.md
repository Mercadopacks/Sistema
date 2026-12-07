# Fase 0.2 — Plan técnico (sin implementar)

**Fecha:** 2026-12-07. Sigue a `auditoria_fase0_sincronizacion_lightdata.md`.
Este documento es **solo propuesta** — ningún archivo, tabla, función ni
migración fue tocado para producirlo. Todas las consultas fueron de lectura
contra la base real.

---

## 1. Zona horaria en las 3 funciones de liquidación

### Evidencia técnica (verificada contra la base real)

- `envios.fecha_estado` es `timestamp with time zone` (timestamptz), precisión de microsegundos — confirmado por `information_schema.columns`.
- No hay NINGÚN override de timezone en ningún nivel: ni `pg_db_role_setting` (vacío), ni `rolconfig` de `authenticated`/`anon`/`postgres`/`service_role`/`authenticator` (ninguno trae `timezone=...`), ni `pg_settings` a nivel de base. La sesión por default (confirmado con `show timezone` sin ningún `SET` previo) es **UTC**. Esto aplica a CUALQUIER conexión que no haga `SET timezone` explícito — incluida la que usa PostgREST para correr estas 3 funciones cuando la pantalla las llama.
- `fecha_estado::date` convierte el timestamptz a fecha usando la timezone de la SESIÓN (UTC) — no la de Argentina (ART = UTC-3 fijo, sin horario de verano).
- Las 3 funciones (`resumen_liquidacion_clientes`, `resumen_matriz_liquidacion_cliente`, `detalle_liquidacion_cliente`) usan exactamente el mismo patrón: `e.fecha_estado::date between p_fecha_inicio and p_fecha_fin` — mismo bug, mismo criterio, replicado 3 veces.

### Envíos concretos mal incluidos/excluidos (reproducible ahora mismo)

Cliente Mix Store, semana 23/11 al 29/11/2026:

**Entran con el corte UTC actual pero NO deberían** (su fecha real en ART es
un día antes, 22/11):

| id_interno | fecha_estado (UTC) | fecha con `::date` (actual, UTC) | fecha real en ART |
|---|---|---|---|
| 1252744 | 2026-11-23 01:53 UTC | 2026-11-23 | **2026-11-22** |
| 1252740 | 2026-11-23 00:19 UTC | 2026-11-23 | **2026-11-22** |

**Faltan con el corte UTC actual pero DEBERÍAN entrar** (su fecha real en
ART es el último día de la semana, 29/11):

| id_interno | fecha_estado (UTC) | fecha con `::date` (actual, UTC) | fecha real en ART |
|---|---|---|---|
| 1277065 | 2026-11-30 02:04 UTC | 2026-11-30 | **2026-11-29** |
| 1277146 | 2026-11-30 00:32 UTC | 2026-11-30 | **2026-11-29** |
| 1277004 | 2026-11-30 00:03 UTC | 2026-11-30 | **2026-11-29** |

**Impacto medido, mismo cliente/semana:** 5582 envíos con el corte actual
(UTC) vs. **5607** con el corte correcto (ART) — una diferencia neta de 25
envíos para un solo cliente en una sola semana, sistemática (siempre en la
misma dirección por franja horaria: entre 21:00 y 23:59 ART, que cae en
00:00-02:59 UTC del día siguiente).

### Riesgo operativo

Cualquier envío entregado entre las 21:00 y las 23:59 (hora Argentina) se
cuenta en la semana SIGUIENTE a la real. Esto afecta **cualquier período**,
no solo esta semana puntual — es sistemático, no un caso aislado. Afecta
directamente el monto de Liquidación Clientes (vía `resumen_liquidacion_
clientes`/`resumen_matriz_liquidacion_cliente`) y el detalle itemizado
(`detalle_liquidacion_cliente`).

### Solución propuesta

Reemplazar, en las 3 funciones, cada aparición de:
```sql
e.fecha_estado::date between p_fecha_inicio and p_fecha_fin
```
por:
```sql
(e.fecha_estado at time zone 'America/Argentina/Buenos_Aires')::date
  between p_fecha_inicio and p_fecha_fin
```

Se prefiere `AT TIME ZONE` explícito (sobre `SET timezone` de sesión)
porque no depende de qué rol/pooler/conexión ejecute la consulta — es
correcto sin importar el contexto, y es el mismo patrón que YA usa el
proyecto en otros lugares (`_medianoche_art()` en
`backfill_fecha_estado_viejos.py`, `_fecha_art_hoy()` en varios scripts).

No hace falta tocar nada de `p_fecha_inicio`/`p_fecha_fin` — ya llegan como
`date` puros (lunes/domingo en términos de calendario ART, resueltos del
lado de `js/core/fechas.js`), no necesitan conversión.

### Archivos y funciones afectadas

- 3 funciones SQL (migración nueva, `create or replace function`, mismo
  patrón que las migraciones de hoy): `resumen_liquidacion_clientes`,
  `resumen_matriz_liquidacion_cliente`, `detalle_liquidacion_cliente`.
- Ningún archivo JS — los parámetros que reciben estas funciones no
  cambian de forma ni de tipo.

### Pruebas necesarias

1. Antes de aplicar: correr el query de comparación de arriba (UTC vs ART)
   para 2-3 clientes más, confirmar que el patrón se repite.
2. Después de aplicar (en una transacción de prueba con rollback, patrón
   ya usado toda la sesión): volver a correr `resumen_matriz_liquidacion_
   cliente` para Mix Store y confirmar que ahora da 5607, no 5582, y que
   los 5 id_interno de la tabla de arriba aparecen/desaparecen del lado
   correcto.
3. Confirmar que las 3 funciones devuelven resultados consistentes entre
   sí para el mismo período (ya se verifica hoy con `totalesDesdeMatriz()`
   del lado de JS, que sólo suma lo que las funciones ya devuelven — no
   hace falta tocar eso).

### Riesgos de regresión

Bajo. Es un `create or replace function` que solo cambia el filtro de
fecha, sin tocar la forma de la tabla devuelta ni la lógica de precios. El
único riesgo real es que **cambia resultados ya mostrados** (una
liquidación PENDIENTE que se vea antes y después del fix puede mostrar un
número de envíos distinto) — pero eso es exactamente la corrección
buscada, no un efecto colateral. Una liquidación ya **generada** no se ve
afectada en absoluto (lee su propio snapshot congelado,
`liquidacion_cliente_detalle`/`_detalle_envio`, no estas funciones).

---

## 2. Reintento de la consulta de historial (fecha_estado)

### Problema confirmado

Reconstruido el escenario exacto en el código (`vincular_choferes_envios.py`,
fix de ayer):

1. Envío transiciona a "Entregado" en un ciclo de 10 min.
2. `obtener_fecha_estado_real(page, id_interno, codigo)` falla
   silenciosamente (si `resp.ok` es falso, o si el `historial` no trae
   ningún evento con ese código de estado) → **devuelve `None`, sin
   excepción**.
3. `fecha_real_por_id` no incluye ese `id_interno` → `fila_actualizada["fecha_estado"]` viaja en `None` → el RPC (`coalesce`) deja `fecha_estado` sin tocar.
4. `estado` SÍ se graba como "Entregado" (esa asignación es incondicional).
5. Próximo ciclo (10 min después): el envío entra a `ids_finales_nuevos`
   (su texto nuevo de Lightdata sigue siendo "Entregado") pero la
   comparación contra la base (`estado_actual_por_id`) ahora también dice
   "Entregado" → **ya no entra en `ids_recien_finales`** (la condición
   exige que el estado actual en la base NO sea final) → nunca más se
   vuelve a pedir el detalle desde este script.

**Confirmado: se pierde la oportunidad.** `con_reintentos()` (el wrapper
existente) no ayuda acá — solo reintenta ante una EXCEPCIÓN de toda la
función `obtener_envios_del_rango` (ej. timeout de login), no ante un
`None` devuelto limpiamente por un envío puntual.

Única red de contención parcial que ya existe: `backfill_fecha_estado_
viejos.py` vuelve a mirar este envío **una sola vez**, el día exacto en
que su `fecha_mercadopacks` cumple `RANGO_DIAS_LIVE` días (la "franja de
borde", que revisa TODOS los envíos de ese día sin importar su estado). Si
esa segunda consulta también falla, no queda ningún mecanismo que lo
vuelva a intentar — solo quedaría disponible corriendo
`backfill_fecha_estado_retroactivo.py` a mano.

### Riesgo operativo

Acotado pero real: cualquier timeout o respuesta vacía puntual del
endpoint de detalle de Lightdata (ya documentado en el proyecto como
flaky) dentro de la ventana de 3 días deja una `fecha_estado` desactualizada
de forma silenciosa, sin ningún aviso ni registro de que quedó pendiente.

### Solución propuesta (acotada, sin cola/arquitectura nueva)

Agregar **una sola columna** a `envios`:

```sql
alter table public.envios
  add column if not exists fecha_estado_pendiente_verificar boolean not null default false;
```

Lógica (en los 2 scripts que ya tocan `fecha_estado`, mínimo cambio):

- En `vincular_choferes_envios.py`, al detectar una transición a estado
  final: si `obtener_fecha_estado_real` devuelve `None`, incluir en el
  payload `"fecha_estado_pendiente_verificar": True` (además de
  `estado`); si devuelve una fecha real, incluir
  `"fecha_estado_pendiente_verificar": False` junto con `fecha_estado`.
- Ampliar el candidato de **ambos** scripts (`vincular_choferes_envios.py`
  y `backfill_fecha_estado_viejos.py`) para que, ADEMÁS de su criterio
  actual, también incluyan cualquier envío con
  `fecha_estado_pendiente_verificar = true` — sin importar su fecha ni su
  ventana — y vuelvan a intentar la consulta de detalle para esos. Esto es
  la única pieza nueva de lógica: una consulta extra, acotada
  (`where fecha_estado_pendiente_verificar`), nunca barre todo el
  universo de nuevo.
- El RPC (`actualizar_envio_lightdata_historico_lote`) se extiende con
  esta columna más, mismo patrón `coalesce` que ya usa para las demás (o
  directo, sin coalesce, ya que siempre se manda un valor explícito
  `true`/`false` cuando corresponde).

Pseudocódigo del cambio en `vincular_choferes_envios.py` (dentro del bucle
que ya arma `fecha_real_por_id`):

```python
for id_interno in ids_recien_finales:
    codigo, _ = codigo_y_texto_por_id[id_interno]
    fecha_real = obtener_fecha_estado_real(page, id_interno, codigo) if codigo else None
    if fecha_real:
        fecha_real_por_id[id_interno] = fecha_real
        pendiente_verificar_por_id[id_interno] = False
    else:
        pendiente_verificar_por_id[id_interno] = True  # NUEVO

# candidatos adicionales: lo que ya quedó marcado pendiente en corridas anteriores
cur = sb.table("envios").select("id_interno,estado").eq("fecha_estado_pendiente_verificar", True).execute().data
# se agregan a ids_recien_finales (con el código de estado actual) para reintentar
```

### Archivos y funciones afectadas

- Migración: 1 columna nueva en `envios` + ajuste del RPC
  `actualizar_envio_lightdata_historico_lote` (agregar el campo al
  `jsonb_to_recordset`).
- `scripts/ingesta_lightdata/vincular_choferes_envios.py`: ampliar
  candidatos + setear la columna.
- `scripts/ingesta_lightdata/backfill_fecha_estado_viejos.py`: ampliar
  `obtener_candidatos()` para incluir también `fecha_estado_pendiente_
  verificar = true`, y limpiar la columna cuando resuelva.

### Pruebas necesarias

1. Simular (con datos falsos, mismo patrón que ya usé para validar el fix
   de ayer) que `obtener_fecha_estado_real` devuelve `None` una vez y un
   valor real la segunda — confirmar que la columna se marca `true` en la
   primera corrida y se limpia en la segunda.
2. Confirmar que un envío YA resuelto (columna en `false`) no entra de
   nuevo en el candidato ampliado (no generar consultas de más).
3. Confirmar que el RPC acepta el campo nuevo sin romper las llamadas
   existentes que no lo manden (requeriría default o manejo de ausencia).

### Riesgos de regresión

Bajo — es aditivo (1 columna nueva con default, no cambia ninguna
columna existente ni su significado). El único cuidado: el volumen de
"pendientes de verificar" debería ser chico (son solo fallos puntuales del
endpoint de detalle, no de todo el listado) — si por algún motivo creciera
mucho, valdría la pena un límite de reintentos (campo de conteo) antes de
dejarlo reintentando para siempre; no lo agrego todavía porque no hay
evidencia de que haga falta — se puede sumar después si se observa en la
práctica.

---

## 3. Protección contra sobrescritura de datos operativos viejos

### Problema confirmado (acotado, no es el camino normal)

`publicar_supabase.py` hace `upsert(lote, on_conflict="id_interno")` con
la fila COMPLETA del export, incluyendo `estado`/`fecha_estado` — sin
ningún `coalesce` ni comparación de "¿esto es más nuevo?". En operación
normal (cron cada 10 min, sin input manual) esto NO es un problema: el
export siempre es de **hoy**, así que solo puede tocar envíos de hoy, y
los vuelve a bajar frescos de Lightdata cada vez (nunca un archivo viejo
guardado).

El camino real de riesgo es **únicamente** el disparo manual
(`workflow_dispatch` con el input `fecha` seteado a un día pasado) — ahí
sí, el export de ESE día pasado trae el `estado`/`fecha_estado` tal como
estaban el día que se generó, y el upsert los reescribiría encima de
cualquier corrección que `vincular_choferes_envios.py` o el backfill
diario hayan hecho desde entonces.

### Riesgo operativo

Bajo en frecuencia (requiere una acción manual deliberada), pero el
impacto si ocurre es real y silencioso — nadie lo notaría hasta ver un
número de liquidación "que volvió a estar mal".

### Solución propuesta (sin cambiar el camino normal)

La idea clave: **solo proteger cuando se sabe que se está procesando un
día que NO es hoy** — eso ya se puede determinar con el dato que el
mismo export trae (`fecha_mercadopacks`), sin depender de que alguien
recuerde pasar una variable de entorno con cuidado.

En `publicar_supabase.py`, separar las filas en 2 grupos antes de subir:

```python
hoy_art = (datetime.now(timezone.utc) - timedelta(hours=3)).date()
es_backfill = any(
    f["fecha_mercadopacks"] and
    datetime.fromisoformat(f["fecha_mercadopacks"]).date() != hoy_art
    for f in filas
)
```

Si `es_backfill` es verdadero:
1. Averiguar qué `id_interno` de este lote YA EXISTEN en `envios`
   (`select id_interno where id_interno in (...)`, igual patrón que ya
   usa `vincular_choferes_envios.py` para su propio chequeo de
   "existentes").
2. Para los que YA EXISTEN: hacer un upsert con un payload que
   **excluye** `estado`, `fecha_estado`, `estado_ml`, `did_cliente`,
   `chofer_lightdata_id`, `logistica_inversa` (los campos operativos que
   los otros 3 procesos mantienen vivos) — solo actualiza lo descriptivo
   (dirección, tracking, cp, etc.).
3. Para los que NO existen (altas nuevas de verdad, aunque sea un día
   viejo — ej. un envío que faltaba): upsert completo, como hoy, sin
   restricción (no hay nada que proteger, es la primera vez que se ve).

Si `es_backfill` es falso (el caso normal, de todos los días): comportamiento IDÉNTICO al actual, sin ningún cambio — cero riesgo de romper la operación de todos los días.

### Archivos y funciones afectadas

- `scripts/ingesta_lightdata/publicar_supabase.py`: cambia `main()` (la
  lógica de upsert), no cambia `construir_filas()` ni el formato del
  `.xls` de entrada.
- Ninguna migración SQL necesaria para esto en particular (es lógica de
  Python, usando columnas que ya existen).

### Pruebas necesarias

1. Simular un lote con `fecha_mercadopacks` = hoy → confirmar que sigue
   el camino de siempre, sin excepciones nuevas, sin tocar la DB real
   (test con mocks, como ya se hace en el proyecto para JS).
2. Simular un lote con `fecha_mercadopacks` de un día pasado, con
   `id_interno` que YA existen en la base con un `estado`/`fecha_estado`
   distinto al del archivo → confirmar que esos 2 campos NO cambian tras
   el upsert, pero sí cambian campos descriptivos si el archivo trae un
   valor distinto.
3. Simular el mismo caso pero con un `id_interno` que NO existe todavía →
   confirmar que se inserta completo, con todos los campos del archivo.

### Riesgos de regresión

Medio-bajo. Es el cambio más delicado de los 4 (toca el camino de alta de
datos) — por eso la propuesta lo deja sin tocar NADA en el camino normal
(detectado por fecha = hoy) y solo agrega una rama distinta para el caso
ya identificado como riesgoso. Recomendaría probarlo primero en
`--dry-run` (agregar esa opción al script si no la tiene) antes de
usarlo en un backfill manual real.

---

## 4. Concurrencia entre los 4 procesos de escritura

### Evidencia técnica

| Proceso | Candidatos (conjunto de `id_interno`) | Disparo | Protección existente |
|---|---|---|---|
| Publicación de export (hoy) + refresco en vivo | `fecha_mercadopacks` = hoy / últimos 3 días | Cada 10 min, cron-job.org, MISMA corrida secuencial | `concurrency: group: publicar-supabase, cancel-in-progress: false` (se encola contra sí mismo) |
| Backfill diario | Fuera de la ventana de 3 días | 1x/día, 05:15 ART, `schedule:` nativo | `concurrency: group: backfill-fecha-estado-viejos` (se encola contra sí mismo); corre fuera del horario operativo (11-21hs ART) del proceso de arriba |
| Backfill retroactivo manual | Rango de fechas arbitrario, elegido a mano | Solo manual, sin workflow propio | Ninguna |

No existe ningún lock a nivel de base de datos (ni `pg_advisory_lock`, ni
columna de versión/timestamp para optimistic locking) entre estos
procesos — la separación es **100% por diseño de candidatos disjuntos**,
no por un mecanismo que lo garantice si alguien rompe esa disciplina.

### ¿Hace falta un lock global?

**No.** Agregar un lock global (ej. `pg_advisory_lock` compartido entre
los 3 scripts) sería complejidad nueva para un problema que, en la
práctica, el diseño actual ya evita en 2 de los 3 casos (los 2 crons
automáticos nunca se solapan en el tiempo NI en candidatos). El único
hueco real es el tercero.

### Único hueco real: el backfill retroactivo manual

Si alguien lo corre durante el horario operativo (11-21hs ART) para un
rango de fechas que **incluye** los últimos `RANGO_DIAS_LIVE` días (hoy
incluido), sí puede pisarse con el refresco en vivo — ambos leerían y
escribirían sobre el mismo `id_interno` casi al mismo tiempo.

### Solución propuesta (protección por registro, no lock)

Agregar una validación de ENTRADA al script, no un lock de base de datos:
si el rango `--desde`/`--hasta` pedido se superpone con la ventana de los
últimos `RANGO_DIAS_LIVE` días (consultando la misma constante que ya usa
`vincular_choferes_envios.py`), el script **recorta automáticamente** el
rango para excluir esos días (con un aviso explícito por consola:
`"Se excluyen los últimos N días -- ya cubiertos por el refresco en
vivo, correr sin --forzar-ventana-viva para evitar pisarse"`), salvo que
se pase un flag explícito tipo `--forzar-ventana-viva` para el caso
excepcional de querer hacerlo a propósito.

Esto es protección por dato (el propio script decide no tocar lo que no
le corresponde), no un lock — coherente con "no agregar complejidad
innecesaria" y con que el resto del diseño ya funciona así.

### Archivos y funciones afectadas

- `scripts/ingesta_lightdata/backfill_fecha_estado_retroactivo.py`:
  agregar el chequeo de rango al principio de `main()`, antes de arrancar
  cualquier consulta.
- Ninguna migración ni cambio de RPC.

### Pruebas necesarias

1. Correr con `--desde`/`--hasta` que incluya hoy → confirmar que recorta
   el rango y avisa.
2. Correr con un rango completamente viejo (como el de hoy, 23-29/11) →
   confirmar que no cambia nada (mismo comportamiento de siempre).
3. Correr con `--forzar-ventana-viva` → confirmar que no recorta.

### Riesgos de regresión

Muy bajo — es una validación adicional al principio de un script manual,
no toca ninguna lógica de los otros 3 procesos ni ninguna tabla.

---

## Resumen — separación cambios chicos vs. mejoras arquitectónicas

### Cambios chicos (acotados, reversibles, recomendado implementar ya)

| # | Cambio | Archivos | Migración |
|---|---|---|---|
| 1 | Zona horaria ART en las 3 funciones de liquidación | 0 archivos JS, 3 funciones SQL | Sí (`create or replace function` x3) |
| 2 | `revoke` del grant `PUBLIC` sobre `actualizar_envio_lightdata_historico_lote` (hallazgo de la Fase 0) | — | Sí (1 línea) |
| 4 | Guardia de rango en el backfill retroactivo (concurrencia) | 1 script Python | No |

### Cambio mediano (acotado pero toca más superficie, probar con cuidado)

| # | Cambio | Archivos | Migración |
|---|---|---|---|
| 2b | Columna `fecha_estado_pendiente_verificar` + candidato ampliado en 2 scripts | 2 scripts Python + RPC | Sí (1 columna + ajuste de RPC) |
| 3 | Protección de `publicar_supabase.py` contra snapshots viejos en backfill manual | 1 script Python | No |

### Mejoras arquitectónicas (fuera de esta ronda, ya señaladas en la Fase 0)

- Cola de pendientes con `proxima_revision_at`/reintentos/backoff
  (Sección 3.C del documento original) — el campo nuevo de la sección 2
  de acá (`fecha_estado_pendiente_verificar`) cubre el caso puntual de
  HOY sin construir toda esa arquitectura; la cola completa seguiría
  siendo una mejora aparte si en el futuro hace falta más que esto.
- Tabla de historial de eventos (Sección 4.5).
- `ESTADOS_LIQUIDABLES` como constante compartida formal (hoy funciona,
  solo es una mejora de mantenibilidad, no corrige ningún bug).

### Orden recomendado

1→2→4 (chicos, bajo riesgo, sin dependencias entre sí — se pueden hacer
en cualquier orden o juntos) → 2b (retoma el fix de ayer, antes de este
no era necesario porque no existía el camino de corrección en vivo) → 3
(el de mayor cuidado, probar en un entorno/rango controlado antes de
confiar en él para un backfill real).

**No se implementó nada de este documento todavía — queda a la espera de
aprobación, punto por punto o en conjunto.**
