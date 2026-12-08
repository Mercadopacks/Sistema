# Reglas de diseño — Mercado Packs · Sistema

> Estas reglas son obligatorias en TODO cambio de interfaz (HTML/CSS/JS). Antes de dar un diseño por terminado, correr la lista de verificación del final. Si una regla choca con lo pedido, avisar en vez de romperla.

## 1. Tokens y valores únicos
- Todos los valores globales de layout y color viven en `:root` como variables: `--dorado: #F5B106`, `--negro: #111`, `--fondo: #efeeea`, `--borde: #ddd9d0`, `--sidebar-w: 280px`, `--sidebar-w-colapsado: 68px`.
- **Prohibido escribir a mano** un número que ya tiene variable (ej. `280px`, `#F5B106`). Si un valor se usa en 2 o más lugares, crear una variable.
- Si hace falta cambiar el ancho del sidebar, se cambia **solo** `--sidebar-w`; todo lo que dependa de él usa `var(--sidebar-w)`.

## 2. Alineación (menú lateral y listas)
- **Una sola columna para íconos:** `.nav-item`, `.nav-group-label` y cualquier fila nueva del menú usan el **mismo padding horizontal (14px)**. Los íconos de todas las filas quedan en el mismo x.
- **Una sola columna para chevrons/flechas/contadores:** van al borde derecho del contenido, todos en el mismo x. Se logra con el texto `flex: 1 1 auto; min-width: 0` y el chevron `flex: 0 0 auto` — **no** con `margin-left:auto` apoyado en que "sobra espacio" (con nombres largos como "Seguimiento de Repartidores" el contenido desborda y el chevron se corre de columna).
- Íconos de menú: 16×16, `flex-shrink: 0`. Chevron: 14×14, `flex: 0 0 auto`. Gap: 12px entre ícono y texto.
- Los submenús (`.nav-subitem`) mantienen su sangría (`padding-left: 30px`) respecto de los ítems principales.

## 3. Textos largos
- Nunca asumir que un nombre cabe. Todo texto dentro de una fila de ancho fijo usa `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap` **y** un atributo `title` con el texto completo.
- Al agregar o renombrar un ítem de menú, probar con el nombre más largo existente ("Seguimiento de Repartidores"). Si no entra, ensanchar `--sidebar-w` o acortar el nombre; nunca dejar que un ícono o flecha se salga del contenedor.
- Un ícono, flecha o botón nunca puede quedar fuera del borde del contenedor ni tapado por otro elemento.

## 4. Estados que siempre hay que contemplar
Todo componente nuevo se revisa en: normal, hover, activo (dorado), desplegado/plegado, sidebar colapsado (solo íconos, 68px), pantalla angosta, y **estado de carga y estado vacío**.
- Mientras se cargan datos se muestra un esqueleto o spinner, o al menos un texto "Cargando…". **Nunca** una tabla vacía ni contadores en 0 que parezcan datos reales.
- Si una carga falla: mensaje de error con botón "Reintentar" (no solo `console.error`).

## 5. Carga de datos (Supabase)
- Por defecto, las pantallas operativas muestran como máximo los **últimos 21 días**. No hay modo "todo el historial" sin que el usuario lo pida explícitamente.
- No bajar miles de filas al navegador para calcular un resumen: usar RPC o vistas que agreguen en el servidor.
- No traer columnas pesadas (observaciones, joins de dirección) en listados; cargarlas en el detalle.
- Cachear lo que cambia poco (roster, parámetros) y no recargar todo al cambiar de sección.
- Cada consulta nueva debe poder usar un índice; evitar `ilike '%texto%'` en filtros de listados. Pasar arrays de estados como parámetro literal (`text[]`), nunca como subconsulta/JOIN en el `WHERE` (rompe el plan del query planner — ver `2026-12-09b_rpc_fallidos_envios_candidatos.sql`).

## 6. Antes de dar por terminado un diseño (checklist)
1. Ejecutar en consola y comprobar que da `true`/`false` como se indica:
   ```js
   const chev=[...document.querySelectorAll('.nav-group-label .chevron')].map(e=>Math.round(e.getBoundingClientRect().x));
   const icons=[...document.querySelectorAll('.nav-item > svg, .nav-group-label > svg:first-child')].map(e=>Math.round(e.getBoundingClientRect().x));
   const clip=[...document.querySelectorAll('.nav-group-label .texto, .nav-item .texto')].some(t=>t.scrollWidth>t.clientWidth);
   ({chevronsIguales:new Set(chev).size===1, iconosIguales:new Set(icons).size===1, textoRecortado:clip});
   // esperado: true, true, false (o recorte intencional con title)
   ```
2. Buscar valores escritos a mano que deberían ser variable: `grep -n "280px\|#F5B106" index.html css/` y confirmar que son coincidencias legítimas de la variable, no números sueltos nuevos.
3. Probar sidebar colapsado y expandido, con el grupo más largo desplegado.
4. Confirmar estados de carga / vacío / error en las pantallas con datos.
5. Informar qué se verificó y qué no.
