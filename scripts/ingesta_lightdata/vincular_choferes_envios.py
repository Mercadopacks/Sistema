"""
vincular_choferes_envios.py
----------------------------
Completa 4 columnas de `envios` pegando al endpoint interno de Lightdata
que lista envíos (modules/envios/listado/procesar_listado.php — ver
lightdata_api_envios.md en la raíz del repo). Ninguna de las 4 está
disponible en el Excel que descarga publicar_supabase.py.

- `chofer_lightdata_id`: cada fila trae `didcadete`, el ID del repartidor
  asignado — el mismo ID que lightdata_usuarios.lightdata_id — así que ya
  no hace falta adivinar el repartidor por nombre (bug real 2026-11-18).
- `logistica_inversa_real`: el filtro `filtros.logisticaInversa` del
  endpoint (0=No/1=Sí/2=Todos) es un flag confiable de Lightdata, pero NO
  se puede pedir como columna de la respuesta — solo sirve como filtro.
  Se resuelve haciendo una segunda consulta filtrada por 1=Sí para el
  mismo día y cruzando los `did` (bug real 2026-11-19: antes se parseaba
  el texto libre de `Logistica Inversa`, que trae literalmente "No" en
  más de 100 casos y los contaba como Cambio por error — ver
  reglas_de_negocio.md).
- `estado_ml` / `did_cliente`: campos `estadoml`/`didCliente` de la misma
  fila de la consulta "todos" — no cuestan una consulta extra, ya vienen
  en la respuesta, solo faltaba guardarlos (pedido 2026-11-19).
- `estado`: el campo `estado_envio` de esa misma fila — el estado REAL del
  envío (mismo vocabulario que la columna "Estado" del Excel de
  publicar_supabase.py: "Entregado", "No entregado", "Devuelto al
  cliente", "A retirar", etc., ver lightdata_api_envios.md §4.1). Bug real
  2026-11-19 (parte 1): ya se pedía esta columna al endpoint pero nunca se
  guardaba, así que `envios.estado` solo se refrescaba una vez por
  publicación de Excel en vez de cada 10 min como el resto de este
  script — un envío podía figurar "No Entregado" en Fallidos durante
  horas después de que Lightdata ya lo marcara "Entregado"/"Devuelto al
  cliente". Bug real 2026-11-19 (parte 2, detectado el mismo día al
  revisar el fix anterior): este endpoint devuelve `estado_envio` como
  CÓDIGO NUMÉRICO (ver CODIGOS_ESTADO más abajo), no como texto — se
  guardaba el número crudo, pisando el texto correcto y rompiendo
  cualquier comparación contra el estado (incluida la exclusión de "A
  retirar" en Fallidos). Se traduce con `texto_estado()`.

Trae un RANGO de días (hoy en ART hacia atrás, RANGO_DIAS_LIVE días, default
2) o el día puntual de FECHA_DESCARGA si se pasa, y actualiza nada más que
esas 5 columnas, en un solo RPC por lote — no toca ningún otro campo del
envío.

Bug real 2026-11-19 (parte 3): hasta ahora este script solo traía el día
de HOY, así que un envío dejaba de refrescarse en vivo apenas pasaba la
medianoche (ART) — un caso de Fallidos que lleva 2+ días abierto quedaba
con el `estado` congelado para siempre en lo que decía el último Excel del
día que se generó, aunque Lightdata ya lo hubiera actualizado (caso real:
tracking 48553756312, 2 días de antigüedad, estado real "Cancelado" en
Lightdata pero el sistema seguía mostrando el estado viejo). Se amplía la
consulta a un rango de `RANGO_DIAS_LIVE` días hacia atrás.

**`RANGO_DIAS_LIVE=3` NO es arbitrario, está medido**: se probó en vivo
contra Lightdata (dry-run real, no un test sintético) con 3/5/7 días.
3 días: ~23s, 7.388 filas, anduvo bien. 5 y 7 días: colgado más de 8
minutos sin responder ni tirar error — NO es un problema de nuestro
timeout (se probó subiéndolo a 60s en `_pedir_todas_las_paginas` y pasó
igual), el propio endpoint de Lightdata se degrada de forma no lineal
pasado cierto rango de fechas (asumible: una consulta sin índice
adecuado del lado de ellos para rangos amplios). Por eso el default quedó
en 3 días hasta el 2026-12-30 — cubre el umbral "pedir" completo (2 días,
`parametros_alertas_fallidos`) y casi todo "prioridad" (3 días), pero NO
"revisar" (5 días): un caso que llega a ese umbral sin resolverse deja de
refrescarse en vivo igual. Si hace falta cubrir ese caso, la solución NO
es subir este número (ya probado que rompe) — ver `qa_fallidos_estado.md`,
sección "Alcance no cubierto", para la alternativa (consulta dirigida por
tracking en vez de barrido por fecha).

Bug real 2026-12-30 (426A, Ecommerce Lab, entregado al 4to día): el rango
era solo por fecha de INGRESO, así que todo lo que se entregaba después del
3er día quedaba sin refrescar. Ahora se consulta ayer y hoy por 3 fechas
distintas (ver TIPOS_FECHA_CAMBIOS), así entra lo que cambió sin importar
cuándo ingresó. Medido contra el Excel completo: "Fecha últi. movimiento"
trajo 6.453 de 6.453 cambios de estado, en 15s contra 71s del rango viejo.
No registra reasignar el repartidor sin cambiar el estado (18 casos), por
eso se suma "Fecha Asignación".

Uso:
    python vincular_choferes_envios.py [--dry-run]
    FECHA_DESCARGA=2026-11-18 python vincular_choferes_envios.py
    RANGO_DIAS_LIVE=5 python vincular_choferes_envios.py  # NO USAR en el cron: colgado y probado, ver arriba

Necesita: LIGHTDATA_USER, LIGHTDATA_PASS, SUPABASE_URL,
SUPABASE_SERVICE_ROLE_KEY (entorno o scripts/.env).
"""

import os
import sys
import time
from datetime import datetime, timezone, timedelta

from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sincronizar_lightdata import _jquery_param, con_reintentos  # noqa: E402

load_dotenv()

LIGHTDATA_URL = "https://mercadopacks.lightdata.app/"
LIGHTDATA_ENDPOINT_ENVIOS = LIGHTDATA_URL + "modules/envios/listado/procesar_listado.php"
TIMEOUT_MS = 20_000
LOTE = 500
TIPOS_FECHA_CAMBIOS = ["1", "3", "15"]  # ingreso, asignación, último movimiento

FILTROS_DEFAULT = {
    "asignado": "2", "nombrecliente": "", "codigocliente": "", "nombre": "", "cp": "",
    "estado": "-1", "origen_entrega": "", "logisticaInversa": "2",
    "fecha_desde": "", "fecha_hasta": "", "zonasdeentrega": "", "origen": "",
    "cadete": "", "idml": "", "idml_tipo": "coincidencia",
    "seguimiento_eflet_tipo": "coincidencia", "seguimiento_eflet": "",
    "tracking_number": "", "tracking_number_tipo": "coincidencia",
    "tipo_fecha": "1",  # 1 = Fecha MercadoPacks, mismo criterio que el resto del sistema
    "domicilio": "0", "servicio": "", "andreani_numero": "",
    "obs": "2", "turbo": "", "tipoClientes": 1, "fotos": "2", "deposito": "",
    "cobranzas": "2", "metodo": "",
}

COLUMNAS_DEFAULT = [
    {"id": 0, "CDB": c, "checked": True, "orden": ""}
    for c in ["nombre_fantasia", "ml_vendedor_id", "flexname", "tracking", "fechaventa",
              "fechagestionar", "nombre", "cp", "zona", "namecadete", "estado_envio"]
]

# `estado_envio` en este endpoint viene como CÓDIGO NUMÉRICO, no como texto
# (bug real 2026-11-19: se guardaba el código crudo en envios.estado,
# pisando el texto correcto — ej. "7" en vez de "A retirar" — lo que a su
# vez rompía cualquier comparación de texto contra ese estado, incluida la
# exclusión de "A retirar" en Fallidos). Tabla de códigos verificada en
# lightdata_api_envios.md §4.1; para los que también aparecen en
# parametros_fallidos_mapeo (migración 2026-11-16_fallidos_cambios.sql) se
# usa esa misma grafía exacta porque es la que matchea con la
# configuración real, aunque no sea 100% consistente entre sí (ej. "Nadie
# 2da visita" en minúscula vs "Entregado 2DA visita" en mayúscula — así
# está en los datos reales, no es un error de tipeo).
CODIGOS_ESTADO = {
    0: "Retirado",
    1: "En planta de procesamiento",
    2: "En camino al destinatario",
    3: "Devolviendo a planta de procesamiento",
    5: "Entregado",
    6: "Nadie",
    7: "A retirar",
    8: "Cancelado",
    9: "Entregado 2DA visita",
    10: "Nadie 2da visita",
    11: "En camino 2da visita",
    12: "En camino reprogramado",
    13: "No entregado",
    14: "Devuelto al cliente",
    15: "Rechazado por el comprador",
    22: "Dirección incorrecta",
    30: "Reprogramado por comprador",
    31: "Reprogramado por meli",
}


def texto_o_none(valor):
    if valor is None:
        return None
    texto = str(valor).strip()
    return texto or None


def texto_estado(valor):
    """Como texto_o_none, pero traduce el código numérico de estado_envio
    a su nombre real (ver CODIGOS_ESTADO). Si ya viene como texto (o un
    código no mapeado), lo deja tal cual en vez de perderlo."""
    texto = texto_o_none(valor)
    if texto is None:
        return None
    try:
        codigo = int(float(texto))
    except ValueError:
        return texto
    return CODIGOS_ESTADO.get(codigo, texto)


def entero_o_none(valor):
    if valor is None or str(valor).strip() in ("", "0"):
        return None
    try:
        return int(float(valor))
    except (TypeError, ValueError):
        return None


def _fecha_art_hoy():
    return (datetime.now(timezone.utc) + timedelta(hours=-3)).date()


# Pedido 2026-12-07: estas 2 constantes y las 2 funciones de abajo vivían
# en backfill_fecha_estado_viejos.py (el cron diario) -- se mueven acá
# (el módulo "base" que los otros 2 scripts de este mismo bug ya importan)
# porque ahora este script TAMBIÉN las necesita, y backfill_fecha_estado_
# viejos.py YA importa de acá -- importar al revés sería un ciclo.
# backfill_fecha_estado_viejos.py pasa a importarlas de acá.
#
# "Cerrado" en la terminología de Lightdata (ver lightdata_api_envios.md
# §4.1) + Cancelado/Rechazado. Grafía EXACTA tal como está en los datos
# reales (verificado contra producción 2026-11-30).
ESTADOS_FINALES_EXACTOS = [
    "Entregado", "Entregado 2DA visita", "Cancelado",
    "Devuelto al cliente", "Rechazado por el comprador",
]
ESTADOS_FINALES = {e.upper() for e in ESTADOS_FINALES_EXACTOS}

LIGHTDATA_ENDPOINT_DETALLE = LIGHTDATA_URL + "modules/envios/alta/controlador.php"


def _parsear_fecha_historial(fecha_str):
    """Formato real de `historial[].fecha`: 'dd/mm/yyyy HH:MM'. Mismo
    criterio de offset ART fijo (-03:00) que el resto del proyecto."""
    if not fecha_str:
        return None
    try:
        dt = datetime.strptime(fecha_str.strip(), "%d/%m/%Y %H:%M")
    except ValueError:
        return None
    return dt.isoformat() + "-03:00"


def obtener_fecha_estado_real(page, id_interno, codigo_estado_actual):
    """Pide el detalle del envío (trae `historial`, cada cambio de estado
    con su fecha real) y devuelve la fecha del cambio MÁS RECIENTE al
    estado actual -- no la primera vez que pasó por ese estado (un envío
    puede entrar y salir de "Entregado" más de una vez, ej. corrección
    manual)."""
    resp = page.request.post(
        LIGHTDATA_ENDPOINT_DETALLE,
        data=f"operador=get&did={id_interno}",
        headers={
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
        },
        timeout=60_000,
    )
    if not resp.ok:
        return None
    cuerpo = resp.json()
    historial = cuerpo.get("historial") or []
    candidatas = [h for h in historial if texto_o_none(h.get("estado")) == str(codigo_estado_actual)]
    if not candidatas:
        return None
    mas_reciente = None
    for h in candidatas:
        fecha = _parsear_fecha_historial(h.get("fecha"))
        if fecha and (mas_reciente is None or fecha > mas_reciente):
            mas_reciente = fecha
    return mas_reciente


def _pedir_todas_las_paginas(page, filtros):
    filas = []
    pagina = 1
    total_paginas = 1
    while pagina <= total_paginas:
        payload = {
            "cantxpagina": LOTE, "pagina": pagina, "excel": 0,
            "filtros": filtros, "columnas": COLUMNAS_DEFAULT,
            "elim": 0, "historico": False,
        }
        # `page.set_default_timeout` NO aplica a `page.request.*` (es un
        # timeout de navegación/acciones de la página, el API request
        # context tiene el suyo propio, 30s por defecto) — bug real
        # 2026-11-19 encontrado al probar rangos de varios días: una página
        # con más filas (por el rango más amplio) tardaba más de 30s en
        # bajar y el request timeouteaba igual aunque TIMEOUT_MS=20_000
        # pareciera decir otra cosa. Se pasa explícito acá, más alto que
        # antes porque ahora las páginas pueden traer más filas.
        resp = page.request.post(
            LIGHTDATA_ENDPOINT_ENVIOS,
            data=_jquery_param(payload),
            headers={
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                "X-Requested-With": "XMLHttpRequest",
            },
            timeout=60_000,
        )
        if not resp.ok:
            raise RuntimeError(f"Lightdata respondió {resp.status} al pedir el listado de envíos.")
        cuerpo = resp.json()
        if not cuerpo.get("estadoLogin", True):
            raise RuntimeError("Lightdata dice que la sesión no está logueada (estadoLogin=false).")
        rows = cuerpo.get("rows") or []
        # PHP serializa un array no contiguo como OBJETO JSON (claves
        # "500","501",...) en vez de lista — visto real en la página
        # 2 en adelante. Sin esto, .extend(dict) agrega las CLAVES
        # (strings) en vez de las filas.
        if isinstance(rows, dict):
            rows = list(rows.values())
        filas.extend(rows)
        total_paginas = cuerpo.get("totalPaginas") or 1
        pagina += 1
    return filas


def obtener_envios_del_rango(usuario, clave, fecha_desde_ddmmyyyy, fecha_hasta_ddmmyyyy, sb, tipos_fecha=("1",)):
    """
    Pagina el endpoint de envíos para un rango de fechas (fecha_desde puede
    ser distinto de fecha_hasta — ver bug real 2026-11-19 parte 3 en el
    docstring del módulo: antes era siempre un solo día, lo que dejaba sin
    refrescar el estado de cualquier caso de Fallidos con más de un día de
    antigüedad). Devuelve (filas_todas, dids_con_logistica_inversa_real,
    fecha_real_por_id, pendiente_verificar_por_id) — la segunda consulta
    (mismo login, filtros.logisticaInversa="1") es la única forma confiable
    de saber si un envío tiene logística inversa de verdad, ver docstring
    del módulo.

    `fecha_real_por_id`: bug real 2026-12-07 -- este script actualiza
    `estado` cada 10 min pero nunca tocaba `fecha_estado`, así que un
    envío que se resuelve (Entregado/Cancelado/etc.) dentro de sus
    primeros `RANGO_DIAS_LIVE` días (el caso normal, no el de borde)
    quedaba con `fecha_estado` congelada en el día que se lo vio por
    primera vez, nunca en el día real de entrega -- rompe cualquier
    cálculo por semana (Liquidación Clientes) que dependa de esa fecha.
    Acá, DENTRO de esta misma sesión ya logueada (evita un segundo login),
    se compara el estado nuevo contra el que ya teníamos en la base y,
    SOLO para los que recién ahora pasaron a un estado final (antes no lo
    eran), se pide el detalle/historial real -- mismo criterio y mismas
    funciones que ya usa el backfill diario (`obtener_fecha_estado_real`),
    aplicado en el momento en que realmente importa en vez de hasta 1 día
    después.

    `pendiente_verificar_por_id`: Etapa 2 (seguimiento 2026-12-08) -- si la
    consulta de detalle de arriba falla (Lightdata no responde, o no trae
    el evento del historial), hoy `estado` igual queda en "Entregado" pero
    `fecha_estado` nunca se corrige, y la corrida siguiente ya NO vuelve a
    considerarlo candidato (el `estado` en la base ya es final) -- se
    pierde la oportunidad para siempre. Para no perderla, se marca
    `envios.fecha_estado_pendiente_verificar = true` y esta misma función
    también reintenta, cada corrida, cualquier id de la ventana de 3 días
    que ya esté marcado así (`ids_pendientes_de_antes` más abajo) -- hasta
    que se confirme la fecha real, nunca se sobreescribe una fecha ya
    confirmada con un reintento fallido (eso solo pasa cuando `fecha_real`
    viene con valor).
    """
    from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        context = browser.new_context()
        page = context.new_page()
        page.set_default_timeout(TIMEOUT_MS)
        try:
            page.goto(LIGHTDATA_URL)
            page.get_by_role("textbox", name="Username").fill(usuario)
            page.get_by_role("textbox", name="Password").fill(clave)
            page.get_by_text("Ingresar").click()
            # Ver nota en sincronizar_lightdata.py: el login es por AJAX, ni
            # "networkidle" ni "load" son confiables para saber que ya
            # terminó — se espera un elemento real de la pantalla logueada.
            try:
                page.get_by_role("button", name="OK").click(timeout=5000)
            except PlaywrightTimeoutError:
                pass
            page.get_by_role("link", name="local_shipping Envios").wait_for()

            filtros_todos = {**FILTROS_DEFAULT, "fecha_desde": fecha_desde_ddmmyyyy, "fecha_hasta": fecha_hasta_ddmmyyyy, "logisticaInversa": "2"}
            filas = []
            filtros_logistica = {**filtros_todos, "logisticaInversa": "1"}
            filas_con_logistica = []
            for tipo in tipos_fecha:
                filas += _pedir_todas_las_paginas(page, {**filtros_todos, "tipo_fecha": tipo})
                filas_con_logistica += _pedir_todas_las_paginas(page, {**filtros_logistica, "tipo_fecha": tipo})
            # Un envío puede venir en varias consultas: queda la más nueva.
            filas = list({f["did"]: f for f in filas if f.get("did")}.values())
            dids_con_logistica = {str(int(float(f["did"]))) for f in filas_con_logistica if f.get("did")}

            # Candidatos a "recién pasó a estado final": el texto nuevo
            # (de Lightdata, esta corrida) es final Y lo que ya teníamos
            # guardado en la base NO lo era (o no existe fila todavía).
            codigo_y_texto_por_id = {}
            for fila in filas:
                did = fila.get("did")
                if not did:
                    continue
                id_interno = str(int(float(did)))
                codigo_y_texto_por_id[id_interno] = (
                    texto_o_none(fila.get("estado_envio")), texto_estado(fila.get("estado_envio")),
                )
            ids_finales_nuevos = [
                id_interno for id_interno, (_, texto) in codigo_y_texto_por_id.items()
                if (texto or "").strip().upper() in ESTADOS_FINALES
            ]

            # Pedido 2026-12-08 (Etapa 2, reintento de historial): además
            # de "quién recién pasó a final", se consulta para TODOS los
            # ids de esta corrida si ya quedaron marcados `fecha_estado_
            # pendiente_verificar` en una corrida anterior (la consulta de
            # detalle falló la primera vez) -- esos entran al mismo
            # reintento, aunque su `estado` en la base YA diga final desde
            # antes (si no se hiciera así, nunca más se los volvería a
            # mirar, ver docstring de obtener_envios_del_rango).
            estado_actual_por_id = {}
            pendiente_verificar_por_id_db = {}
            todos_los_ids = list(codigo_y_texto_por_id.keys())
            for i in range(0, len(todos_los_ids), LOTE):
                lote_ids = todos_los_ids[i:i + LOTE]
                data = sb.table("envios").select("id_interno,estado,fecha_estado_pendiente_verificar").in_("id_interno", lote_ids).execute().data
                for fila_db in data:
                    estado_actual_por_id[fila_db["id_interno"]] = fila_db.get("estado")
                    pendiente_verificar_por_id_db[fila_db["id_interno"]] = fila_db.get("fecha_estado_pendiente_verificar")

            ids_recien_finales = [
                id_interno for id_interno in ids_finales_nuevos
                if (estado_actual_por_id.get(id_interno) or "").strip().upper() not in ESTADOS_FINALES
            ]
            ids_pendientes_de_antes = [
                id_interno for id_interno in ids_finales_nuevos
                if pendiente_verificar_por_id_db.get(id_interno) is True and id_interno not in ids_recien_finales
            ]
            ids_a_reintentar = ids_recien_finales + ids_pendientes_de_antes

            fecha_real_por_id = {}
            pendiente_verificar_por_id = {}
            if ids_a_reintentar:
                print(f"  {len(ids_recien_finales)} envío/s recién pasaron a estado final, "
                      f"{len(ids_pendientes_de_antes)} reintento/s de una corrida anterior -- "
                      f"pidiendo fecha real de historial...")
            for id_interno in ids_a_reintentar:
                codigo, _ = codigo_y_texto_por_id[id_interno]
                if not codigo:
                    continue
                fecha_real = obtener_fecha_estado_real(page, id_interno, codigo)
                if fecha_real:
                    fecha_real_por_id[id_interno] = fecha_real
                    pendiente_verificar_por_id[id_interno] = False
                else:
                    # Sigue sin resolverse -- se marca (o se deja marcado)
                    # para que la próxima corrida (acá o en el backfill
                    # diario) lo vuelva a intentar, sin perder la
                    # oportunidad. NUNCA se toca fecha_estado acá (no hay
                    # fecha real que confirmar).
                    pendiente_verificar_por_id[id_interno] = True

            return filas, dids_con_logistica, fecha_real_por_id, pendiente_verificar_por_id
        finally:
            context.close()
            browser.close()


def main():
    dry_run = "--dry-run" in sys.argv[1:]

    usuario = os.environ.get("LIGHTDATA_USER")
    clave = os.environ.get("LIGHTDATA_PASS")
    if not usuario or not clave:
        sys.exit("Faltan las variables de entorno LIGHTDATA_USER / LIGHTDATA_PASS.")

    fecha_descarga = os.environ.get("FECHA_DESCARGA")
    if fecha_descarga:
        # Día puntual (uso manual/backfill) — desde = hasta, igual que antes.
        fecha_hasta = datetime.strptime(fecha_descarga, "%Y-%m-%d").date()
        fecha_desde = fecha_hasta
    else:
        fecha_hasta = _fecha_art_hoy()
        rango_dias = int(os.environ.get("RANGO_DIAS_LIVE", "2"))
        fecha_desde = fecha_hasta - timedelta(days=rango_dias - 1)
    fecha_desde_ddmmyyyy = fecha_desde.strftime("%d/%m/%Y")
    fecha_hasta_ddmmyyyy = fecha_hasta.strftime("%d/%m/%Y")

    # Pedido 2026-12-07: `sb` se arma ACÁ (antes se armaba más abajo, solo
    # para el camino de escritura real) porque obtener_envios_del_rango ya
    # lo necesita para comparar contra el estado actual y resolver
    # fecha_estado dentro de la misma sesión logueada -- incluido en
    # --dry-run, a propósito (mismo criterio que el resto del proyecto:
    # dry-run muestra qué pasaría, no se salta la parte de lectura).
    url = os.environ["SUPABASE_URL"]
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    sb = create_client(url, key)

    print(f"Lightdata: pidiendo envíos del {fecha_desde_ddmmyyyy} al {fecha_hasta_ddmmyyyy} (login por Playwright)...")
    inicio = time.monotonic()
    filas, dids_con_logistica, fecha_real_por_id, pendiente_verificar_por_id = con_reintentos(
        lambda: obtener_envios_del_rango(usuario, clave, fecha_desde_ddmmyyyy, fecha_hasta_ddmmyyyy, sb,
                                         tipos_fecha=["1"] if fecha_descarga else TIPOS_FECHA_CAMBIOS)
    )
    pendientes_sin_resolver = sum(1 for v in pendiente_verificar_por_id.values() if v)
    print(f"{len(filas)} envíos en el rango. {len(dids_con_logistica)} con logística inversa real (Lightdata). "
          f"{len(fecha_real_por_id)} con fecha_estado recién corregida (transición a estado final detectada). "
          f"{pendientes_sin_resolver} siguen pendientes de verificar (se reintentan en la próxima corrida). "
          f"({time.monotonic() - inicio:.1f}s pidiendo a Lightdata)")

    actualizaciones = []
    sin_cadete = 0
    con_cadete = 0
    for fila in filas:
        did = fila.get("did")
        if not did:
            continue
        id_interno = str(int(float(did)))

        fila_actualizada = {
            "id_interno": id_interno,
            "logistica_inversa_real": id_interno in dids_con_logistica,
            "estado": texto_estado(fila.get("estado_envio")),
            "estado_ml": texto_o_none(fila.get("estadoml")),
            "did_cliente": entero_o_none(fila.get("didCliente")),
            # None cuando no hubo transición a estado final en esta corrida
            # -- actualizar_envio_lightdata_historico_lote() hace
            # coalesce(x.fecha_estado, e.fecha_estado), así que un None acá
            # deja la columna tal como estaba, nunca la pisa. Mismo
            # criterio para fecha_estado_pendiente_verificar (Etapa 2).
            "fecha_estado": fecha_real_por_id.get(id_interno),
            "fecha_estado_pendiente_verificar": pendiente_verificar_por_id.get(id_interno),
        }

        # Bug real 2026-12-21: antes, cuando Lightdata reportaba el envío
        # desasignado (didcadete vacío/0), esta columna simplemente NO se
        # mandaba en el payload -- y el RPC hacía
        # coalesce(x.chofer_lightdata_id, e.chofer_lightdata_id), que trata
        # "no vino" igual que "vino en null": una vez asignado un chofer acá
        # nunca se podía volver a limpiar (caso real: tracking 48810847424
        # quedó para siempre con el chofer viejo "REPROGRAMAR REPROGRAMAR"
        # aunque Lightdata lo desasignó el 15/12). Ahora se manda siempre
        # la columna, con 0 como sentinel explícito de "desasignado" -- el
        # RPC (ver migración 2026-12-21) lo traduce a NULL. 0 nunca es un
        # lightdata_id real.
        didcadete = fila.get("didcadete")
        if not didcadete or str(didcadete) == "0":
            sin_cadete += 1
            fila_actualizada["chofer_lightdata_id"] = 0
        else:
            fila_actualizada["chofer_lightdata_id"] = int(float(didcadete))
            con_cadete += 1

        actualizaciones.append(fila_actualizada)

    print(f"Con repartidor asignado: {con_cadete}. Sin asignar: {sin_cadete}.")

    if dry_run:
        print("(--dry-run: no se escribió nada en Supabase)")
        return

    if not actualizaciones:
        print("Nada para actualizar.")
        return

    # Algunos envíos del día pueden no estar publicados todavía (llegaron
    # después del último ciclo de publicar_supabase.py) — un update a
    # ciegas no rompe nada (un UPDATE sobre un id_interno que no existe
    # simplemente no afecta ninguna fila), pero no tiene sentido mandarlo:
    # se filtra a los que YA existen y se reporta cuántos quedaron para el
    # próximo ciclo.
    todos_los_ids = [a["id_interno"] for a in actualizaciones]
    existentes = set()
    for i in range(0, len(todos_los_ids), LOTE):
        lote_ids = todos_los_ids[i:i + LOTE]
        data = sb.table("envios").select("id_interno").in_("id_interno", lote_ids).execute().data
        existentes.update(r["id_interno"] for r in data)

    actualizaciones = [a for a in actualizaciones if a["id_interno"] in existentes]
    print(f"Ya publicados y listos para actualizar: {len(actualizaciones)}/{len(todos_los_ids)} (el resto se completa solo en el próximo ciclo).")

    # UPDATE real por RPC jsonb (ver migración 2026-11-19): un upsert
    # parcial (solo algunas columnas, sin el resto de columnas NOT NULL)
    # le erraba al ON CONFLICT y terminaba intentando INSERTAR una fila
    # incompleta — bug real, no una corrida con suerte. Este RPC hace un
    # UPDATE de verdad, nunca inserta, y actualiza las columnas en un solo
    # viaje por lote.
    # Pedido 2026-12-07: pasa de `actualizar_envio_lightdata_vivo_lote` a
    # `actualizar_envio_lightdata_historico_lote` -- misma función salvo
    # que esta también admite `fecha_estado` (coalesce-safe: si viene None,
    # no la toca), ya existente y usada por el backfill diario/retroactivo
    # -- no hizo falta ninguna migración nueva para este fix.
    for i in range(0, len(actualizaciones), LOTE):
        lote = actualizaciones[i:i + LOTE]
        sb.rpc("actualizar_envio_lightdata_historico_lote", {"filas": lote}).execute()
        print(f"  actualizados {min(i + LOTE, len(actualizaciones))}/{len(actualizaciones)}")

    print("Listo.")


if __name__ == "__main__":
    main()
