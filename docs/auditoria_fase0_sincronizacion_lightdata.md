# Auditoría Fase 0 — Sincronización Lightdata → Supabase

**Fecha:** 2026-12-07
**Alcance:** respuesta a `propuesta_sincronizacion_lightdata_para_claude.md` — solo
diagnóstico, sin modificar código ni ejecutar migraciones.

---

## Matriz de procesos

| Proceso | Qué consulta | Qué columnas escribe | Frecuencia / disparo | Riesgo de regresión |
|---|---|---|---|---|
| `descargar_lightdata.py` + `publicar_supabase.py` | Export completo filtrado por `Fecha MercadoPacks = hoy` (sin filtro de estado) | `envios`: ~25 columnas incl. `estado`, `fecha_estado`, `fecha_mercadopacks` (upsert FULL-ROW por `id_interno`) + `envios_contacto_destinatario` | **Cada 10 min**, vía `publicar_supabase.yml` (cron-job.org, 11-21hs ART, L-S). `FECHA_DESCARGA` siempre = hoy salvo override manual | Bajo en operación normal (ver Riesgo B abajo); real solo con re-disparo manual con fecha vieja |
| `vincular_choferes_envios.py` | Endpoint "listado", últimos `RANGO_DIAS_LIVE=3` días | `estado`, `estado_ml`, `did_cliente`, `logistica_inversa_real`, `chofer_lightdata_id`, y desde 2026-12-07 `fecha_estado` (solo en transición a final) | Cada 10 min, **mismo workflow y misma corrida** que la fila de arriba (corre justo después, secuencial, no en paralelo) | Bajo — ver detalle Riesgo B |
| `backfill_fecha_estado_viejos.py` | Candidatos de la propia base (fuera de la ventana de 3 días) → Lightdata por tracking, 1 a 1 | `estado` (SIEMPRE, sea final o no) + `fecha_estado` (solo si resolvió a final) | 1 vez/día, 05:15 ART (`backfill_fecha_estado_diario.yml`, `schedule:` nativo) | Bajo — candidatos disjuntos del resto |
| `backfill_fecha_estado_retroactivo.py` | Consulta masiva Lightdata (`tipo_fecha=15`) + detalle 1 a 1 solo para diferencias | `estado` + `fecha_estado`, mismo RPC que el de arriba | Manual únicamente, sin workflow propio | Bajo, pero sin protección si se corre a mano mientras el ciclo de 10 min está activo |
| `resumen_liquidacion_clientes` / `resumen_matriz_liquidacion_cliente` / `detalle_liquidacion_cliente` (SQL) | Lectura de `envios` por `fecha_estado` + estado liquidable hardcodeado | — (solo lectura) | Bajo demanda (pantallas) | N/A |

---

## Respuestas puntuales a lo pedido en la Fase 0

1. **¿`publicar_supabase.py` puede pisar estado/fecha más nuevos?** Confirmado en
   el workflow (`publicar_supabase.yml`): la descarga+publicación y el refresco
   en vivo van **en la MISMA ejecución, secuenciales, cada 10 min** — no son
   procesos independientes con horarios distintos. Para los envíos de HOY (los
   únicos que `publicar_supabase.py` puede tocar, porque el export solo trae
   "Fecha MercadoPacks = hoy"), el riesgo de pisar un dato más nuevo es bajo
   porque se re-descarga fresco de Lightdata cada vez, no un archivo viejo
   guardado. El riesgo real y confirmado es otro: **un re-disparo manual del
   workflow con `fecha` vieja sí puede sobrescribir `estado`/`fecha_estado` con
   un snapshot de ese día pasado** (upsert full-row, sin ninguna comparación de
   "¿esto es más nuevo?").
2. **¿El backfill diario refresca estados no finales?** Sí — confirmado en el
   código (`backfill_fecha_estado_viejos.py`): `estado` se escribe para TODO
   candidato, llegue o no a estado final. Solo `fecha_estado` queda
   condicionada a que haya resuelto. El **Riesgo A del documento original no
   está confirmado** tal como está descripto — ya existe esa cobertura, aunque
   sea diaria (no en vivo).
3. **Franja de borde**: confirmado, es el día calendario exacto donde
   `fecha_mercadopacks` sale de la ventana de 3 días — una sola vez en la vida
   de cada envío.
4. **¿El detalle devuelve la fecha del cambio final correcto?** Sí — toma el
   evento MÁS RECIENTE del historial que coincide con el código de estado
   actual, no el primero.
5. **¿Ejecuciones simultáneas?** No hay locking explícito entre los 5
   procesos, pero en la práctica no colisionan: dos tienen `concurrency` (se
   encolan contra sí mismos, no entre sí), el diario corre de madrugada
   (05:15 ART) fuera del horario operativo (11-21hs ART) del otro, y cada uno
   opera sobre un conjunto de `id_interno` disjunto por diseño (ventana de 3
   días vs. fuera de ella). El retroactivo manual es el único sin ninguna
   protección si se lo corre durante el horario operativo.
6. **¿El RPC es atómico y evita escrituras viejas?** Atómico sí (un solo
   `UPDATE`). "Evita escrituras viejas": **no** — es puro "last write wins"
   por orden de llegada, sin comparar timestamps. Hoy no causa problemas
   porque los candidatos son disjuntos, pero es una garantía que no existe a
   nivel de código, solo de diseño operativo.
7. **¿Misma zona horaria entre `fecha_estado` y `fecha_mercadopacks`?** Sí,
   ambas se graban con offset `-03:00` explícito de forma consistente en los 2
   scripts de escritura.

---

## Hallazgo adicional (no estaba en el documento original, encontrado hoy)

Las 3 funciones SQL de liquidación comparan `fecha_estado::date between ...`
**sin fijar la zona horaria de la sesión** — el cast `::date` usa UTC (el
default de Postgres/PostgREST), no ART. Medido hoy contra datos reales: esto
corre el límite de una semana en 3 horas y cambia el conteo en ±25 envíos
para un cliente con buen volumen. Es un bug real, independiente del de
`fecha_estado` congelada, y encaja directo en la Sección 4.2 del documento
("no comparar fechas... normalizar zona horaria").

---

## Verificado en la base (no solo en el código)

- `id_interno` **es la PRIMARY KEY real** de `envios` — la Sección 4.1 del
  documento ya está satisfecha, no hace falta agregar ninguna constraint.
- **No existe ninguna tabla de historial/eventos de cambios** (Sección 4.5) —
  confirmado, no hay nada equivalente.
- **No existe ninguna tabla/estructura de "cola de pendientes"** (Sección
  3.C, "la mejora principal" según el documento) — confirmado, no existe hoy.
- Hallazgo de seguridad menor: `actualizar_envio_lightdata_historico_lote`
  tiene el `EXECUTE` grant abierto a `PUBLIC` (incluido `anon`) por un
  descuido en su migración (a diferencia de su gemela `_vivo_lote`, que sí lo
  revoca explícitamente). **No es explotable hoy** porque ni `authenticated`
  ni `anon` tienen `UPDATE` sobre `envios` — el intento fallaría por permisos
  de tabla — pero es una inconsistencia de defensa en profundidad que vale la
  pena cerrar.
- `ESTADOS_FINALES` (5 estados) SÍ es un conjunto Python explícito y
  centralizado (compartido entre los 3 scripts de ingesta). `ESTADOS_LIQUIDABLES`
  (2 estados: Entregado, Entregado 2da visita) **no existe como conjunto
  explícito** — está hardcodeado como el mismo literal SQL repetido en 3
  funciones distintas. Funciona, pero no es lo que pide la Sección 4.4.

---

## Qué funciona bien y no tocaría

- Separación alta inicial / refresco en vivo / backfill diario / retroactivo
  — la arquitectura de 4 capas ya existe tal como la describe el documento.
- `id_interno` como clave, ventana de 3 días (medida, no arbitraria),
  `coalesce` en los RPC, `--dry-run` en el retroactivo, zona horaria
  consistente en la escritura.
- El fix del 2026-12-07 (transición→detalle→`fecha_estado` en vivo) ya cubre
  exactamente la Sección 3.B del documento.

---

## Qué cambiaría (pendiente de aprobación)

Por prioridad, cada uno acotado y reversible por separado:

1. Fix de zona horaria en las 3 funciones de liquidación (hallazgo de hoy) —
   1 migración chica.
2. `revoke execute ... from public` en
   `actualizar_envio_lightdata_historico_lote` — 1 migración trivial.
3. Formalizar `ESTADOS_LIQUIDABLES` como constante compartida (Python, y
   sería bueno también server-side) en vez de 3 copias hardcodeadas.
4. La mejora grande del documento (Sección 3.C, cola de pendientes con
   `proxima_revision_at`/reintentos/backoff) — esto es un cambio de
   arquitectura real, no un fix chico. Debería ir en una ronda aparte con su
   propio plan, no mezclado con los 3 anteriores.
5. Tabla de historial de eventos (Sección 4.5) — mismo criterio, cambio de
   alcance propio.

**No se implementó nada de esto todavía — queda a la espera de aprobación.**
