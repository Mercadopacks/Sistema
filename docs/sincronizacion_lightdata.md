# Sincronización Lightdata → Supabase (`envios`)

Este documento explica, de punta a punta, cómo llegan y se mantienen
actualizados los datos de envíos desde Lightdata (el sistema externo de
logística) hasta la tabla `envios` de este sistema. Son 5 scripts
independientes, cada uno con una responsabilidad y una frecuencia
distinta — viven en `scripts/ingesta_lightdata/`.

## 1. Panorama general

```
Lightdata (sistema externo)
   │
   │  1x/día (filtra por "Fecha MercadoPacks" = hoy)
   ▼
descargar_lightdata.py ──► datos_crudos/*.xls (export crudo)
   │
   │  se corre a mano con el .xls de arriba
   ▼
publicar_supabase.py ──► INSERT/UPSERT inicial en `envios`
                          (así nace cada fila — UNA SOLA VEZ en su vida,
                          el día que su "Fecha MercadoPacks" es hoy)

   cada 10 min, en paralelo, para TODO lo de los últimos 3 días:
vincular_choferes_envios.py ──► UPDATE de `estado`/`chofer_lightdata_id`/
                                 `logistica_inversa_real`/`estado_ml`/
                                 `did_cliente` -- y (desde 2026-12-07)
                                 también `fecha_estado`, pero SOLO el
                                 envío puntual que recién pasó a un
                                 estado final en ESE ciclo.

   1x/día (cron), para todo lo que ya salió de la ventana de 3 días:
backfill_fecha_estado_viejos.py ──► corrige fecha_estado + estado de
                                     cualquier envío que vincular_choferes_
                                     envios.py ya no está mirando.

   a mano, una sola vez, para un rango de fechas puntual (ej. reparar un
   bug ya corregido hacia adelante, o investigar una diferencia con
   Lightdata):
backfill_fecha_estado_retroactivo.py
```

Cada uno de estos scripts toca columnas DISTINTAS (o el mismo subconjunto,
pero con una condición de disparo distinta) — es clave para entender por
qué un dato puede estar desactualizado: hay que preguntarse CUÁL de estos
5 procesos es responsable de esa columna en ese momento, no asumir que
"todo se actualiza solo".

## 2. `descargar_lightdata.py` — el alta inicial (1 vez por día, por envío)

- Inicia sesión en Lightdata (Playwright) y descarga el **listado completo
  de envíos cuya "Fecha MercadoPacks" es la fecha objetivo** (hoy o ayer,
  según `MODO_FECHA`/`FECHA_DESCARGA`), sin filtrar por estado — trae
  entregados, cancelados, en camino, lo que sea, de ESE día.
- Esto es clave: un envío con "Fecha MercadoPacks" = 5 de noviembre
  **aparece en el export UNA SOLA VEZ en toda su vida** — el día que se
  corre este script para el 5 de noviembre. Ningún día posterior lo vuelve
  a traer (los exports de días posteriores filtran por SU PROPIA fecha).
- Es una copia deliberada de un script del repo de producción
  (`mercadopacks-metricas-diarias`) — no un paquete compartido. Si
  Lightdata cambia el formato del export, hay que arreglarlo a mano en los
  dos repos.
- Corre 5 veces por día vía GitHub Actions (11/13/15/18hs y 00hs ART) —
  las 4 primeras traen una "foto" del día en curso (`MODO_FECHA=hoy`), la
  de las 00hs cierra el día anterior (`MODO_FECHA=ayer`, el default).

## 3. `publicar_supabase.py` — sube el crudo a `envios`

- Toma el `.xls` que bajó el script anterior y hace un
  `upsert(..., on_conflict="id_interno")` a `envios` (y a
  `envios_contacto_destinatario`), en lotes de 500.
- Acá es donde nace cada fila de `envios`: **`fecha_mercadopacks` y
  `fecha_estado` se graban las dos en este momento**, tomadas
  directamente de las columnas "Fecha MercadoPacks" y "Fecha estado" del
  export — `fecha_estado` NO es un invento ni una copia de
  `fecha_mercadopacks`, es un campo real de Lightdata, pero representa
  **el estado que tenía el envío en el momento exacto de ESTE export**, no
  necesariamente su estado final.
- Como el export de un envío puntual solo existe el día de su "Fecha
  MercadoPacks" (ver arriba), si ese envío **no se resolvió todavía** ese
  mismo día (lo normal: un envío tarda 1 a varios días en entregarse),
  esta es la ÚLTIMA vez que algo escribe en `fecha_estado` a través de
  este camino — nunca más se vuelve a tocar por acá, porque nunca más
  aparece en ningún export futuro.
- Corre automatizado cada 10 min (`publicar_supabase.yml`, cron-job.org)
  — pero en la práctica solo tiene datos nuevos para subir cuando
  `descargar_lightdata.py` generó un `.xls` nuevo ese rato; el resto de
  las corridas re-sube lo mismo sin cambios.

## 4. `vincular_choferes_envios.py` — refresco en vivo (cada 10 min)

Este es el que mantiene vivo el estado del día a día. Corre cada 10
minutos y pide a Lightdata (otro endpoint distinto, el "listado" con
filtros, no el export) **todos** los envíos de los últimos
`RANGO_DIAS_LIVE` días (default 3 — número medido, no arbitrario: 5 o 7
días cuelgan el endpoint de Lightdata, ver comentario en el propio
archivo).

Por cada envío de esa ventana, actualiza:
- `estado` (el texto real, ej. "Entregado", "En camino al destinatario")
- `estado_ml`, `did_cliente`, `logistica_inversa_real`, `chofer_lightdata_id`

**Hasta el 2026-12-06 NO tocaba `fecha_estado`** — por eso un envío que se
resolvía (pasaba a Entregado/Cancelado/etc.) dentro de sus primeros 3 días
(el caso normal) quedaba con `fecha_estado` congelada en la fecha de su
alta (ver sección 3), aunque el texto de `estado` ya dijera correctamente
"Entregado". Esto rompía cualquier cálculo que agrupe envíos "por semana
de entrega" usando `fecha_estado` (Liquidación Clientes es el caso
principal) — un cliente podía mostrar más o menos envíos "entregados esta
semana" de los que Lightdata realmente confirma para esa semana, según
qué tan rápido se resuelven sus envíos.

**Fix (2026-12-07)**: ahora, dentro de la misma sesión ya logueada (sin
pagar un segundo login), este script:
1. Compara el `estado` nuevo de cada envío contra el que ya teníamos
   guardado en la base.
2. Si el nuevo es un estado **final** (Entregado, Entregado 2da visita,
   Cancelado, Devuelto al cliente, Rechazado por el comprador) y el que
   ya teníamos **no lo era** — es decir, recién transicionó en ESTE
   ciclo — pide el detalle/historial real de ese envío puntual
   (`obtener_fecha_estado_real`, endpoint
   `modules/envios/alta/controlador.php?did=<id>`, trae la fecha real de
   cada cambio de estado) y corrige `fecha_estado` con el valor real.
3. Si ya era final antes, o sigue sin serlo, no hace la consulta extra —
   esto es a propósito: pedirle a Lightdata el detalle de **todos** los
   envíos de la ventana (miles) en cada corrida de 10 min no entra en el
   tiempo disponible y sobrecargaría su servidor (ver sección 6). Al
   hacerlo solo para los que **recién** transicionan, cada envío paga ese
   costo extra una sola vez en toda su vida, el día real que se resuelve.

Escribe todo junto con el RPC `actualizar_envio_lightdata_historico_lote`
(`fecha_estado = coalesce(x.fecha_estado, e.fecha_estado)` — si no hay
corrección en ese ciclo, se manda `null` y el `coalesce` deja el valor
existente intacto, nunca lo borra).

## 5. `backfill_fecha_estado_viejos.py` — red de contención diaria

Cron de una vez al día. Cubre lo que el script anterior, por diseño,
nunca mira: envíos que **ya salieron** de la ventana de `RANGO_DIAS_LIVE`
días (hoy, 3) sin haberse resuelto a tiempo (tardaron más de 3 días en
llegar a un estado final).

- Candidatos: (a) **franja de borde** — todo envío cuya `fecha_mercadopacks`
  es EXACTAMENTE el día que hoy sale de la ventana de 3 días, sin importar
  su estado (es el único día en que puede "escapar" del refresco en vivo
  sin que nada haya vuelto a mirar su `fecha_estado`); (b) **viejos
  pendientes** — cualquier envío con `fecha_mercadopacks` más vieja que esa
  franja y que sigue sin estado final (se revisa todos los días hasta que
  se resuelve).
- Para cada candidato, consulta Lightdata por tracking (`consultar_tracking`,
  reutilizada de `backfill_estado_fallidos_viejos.py`) y, si llegó a un
  estado final, pide el detalle/historial real (misma función
  `obtener_fecha_estado_real` que ahora también usa el script de arriba) y
  corrige `estado` + `fecha_estado` juntos.
- Con el fix de la sección 4, el universo de envíos que este cron todavía
  necesita tocar se reduce bastante (el caso común — se resuelve dentro de
  3 días — ya queda cubierto en vivo) pero sigue siendo necesario para el
  caso de los envíos que tardan más de 3 días en resolverse.

## 6. `backfill_fecha_estado_retroactivo.py` — herramienta manual

No es un cron — se corre a mano, una vez, para un rango de fechas puntual
(`--desde AAAA-MM-DD --hasta AAAA-MM-DD [--dry-run]`). Pensado para:
- Reparar historial de ANTES de que existiera el fix de la sección 4/5
  (envíos ya resueltos hace tiempo, con `fecha_estado` todavía congelada).
- Investigar una diferencia puntual contra Lightdata (ej. "esta semana me
  da 5582 y Lightdata dice 5525").

Es más rápido que repetir la lógica de "un tracking a la vez" del cron
diario para un rango grande: usa una consulta MASIVA de Lightdata
(`tipo_fecha=15`, "Fecha último movimiento") que en un solo pedido trae
TODOS los `did` que Lightdata confirma en un estado final dentro del
rango — la compara contra lo que ya tenemos en la base con ese mismo
criterio (mismo estado final + `fecha_estado` en ese mismo rango) y
**solo** para la diferencia (lo que no coincide de los dos lados) hace la
consulta cara de detalle, una por una. Siempre con `--dry-run` primero
para ver cuántas diferencias hay antes de escribir nada.

## 7. Por qué un período de Liquidación Clientes puede no coincidir con Lightdata

Con todo lo anterior: si "Liquidación Clientes" (que agrupa por
`fecha_estado`) muestra un número de envíos entregados en una semana
distinto al que da Lightdata filtrando por esa misma semana, la causa casi
siempre es la misma — una parte de los envíos de esa semana nunca tuvo su
`fecha_estado` corregida a la fecha real (sigue en el valor de alta, ver
sección 3), y eso puede sumar O restar envíos de la semana que se está
mirando:
- Envíos que **entraron antes** de esa semana pero se **entregaron
  durante** esa semana → su `fecha_estado` quedó en la semana vieja → NO
  aparecen en la semana que se está mirando (se cuentan de menos).
- Envíos que **entraron durante** esa semana pero se **entregaron
  después** → el texto ya dice "Entregado" (eso sí se refresca en vivo)
  pero `fecha_estado` sigue en la semana de alta → SÍ aparecen en la
  semana que se está mirando, aunque no corresponda (se cuentan de más).

Como el volumen de envíos no suele caer semana a semana, el segundo efecto
típicamente pesa más que el primero — por eso es más común ver el sistema
mostrando **más** entregados de los reales que menos. El fix de la sección
4 evita que este desfasaje se siga generando hacia adelante; para corregir
semanas YA pasadas hay que correr `backfill_fecha_estado_retroactivo.py`
con ese rango puntual (sección 6).
