"""
backfill_fecha_estado_viejos.py
------------------------------------
Corre 1 vez por día desde el cron (`backfill_fecha_estado_diario.yml`)
para arreglar el problema de RAÍZ detectado 2026-11-28/29/30 (ver
`scripts/migraciones/2026-11-30_backfill_fecha_estado_envios_viejos.sql`
y `reglas_de_negocio.md`, changelog): `envios.fecha_estado` (la fecha que
usa Liquidación Clientes para ubicar un envío en una semana) se graba UNA
SOLA VEZ, el día que `descargar_lightdata.py` trae ese envío por primera
vez (filtra por "Fecha MercadoPacks" = hoy). El refresco en vivo de cada
10 min (`vincular_choferes_envios.py`, RANGO_DIAS_LIVE=3 días, misma
fecha de referencia) actualiza el TEXTO de `estado` dentro de esa ventana
de 3 días, pero nunca toca `fecha_estado` — un envío que tarda más de 3
días en resolverse sale de esa ventana antes de resolverse y queda con
`fecha_estado` congelada en una fecha vieja (la de cuando todavía estaba
"En planta"/"En camino"/etc.), aunque el texto del estado sí diga
"Entregado" más tarde.

Medido contra producción (comparación en vivo contra Lightdata, período
16→22 nov 2026): 75 de 134 clientes con al menos un envío mal fechado por
esto en una sola semana (163 contados de más, 413 contados de menos).

Qué hace, para cada envío candidato (ver `obtener_candidatos()`):
  1. Reutiliza `consultar_tracking()` de `backfill_estado_fallidos_viejos.py`
     (ya probado, mismo criterio de desambiguación por `did` para
     trackings cortos que calzan con más de un envío de Lightdata) para
     traer el estado/estado_ml/logística/cliente ACTUALES.
  2. Si el estado actual ya es uno "final" (Entregado, Entregado 2da
     visita, Cancelado, Devuelto al cliente, Rechazado por el comprador)
     y distinto al que ya teníamos, pide el DETALLE del envío
     (`modules/envios/alta/controlador.php?operador=get&did=<id>`, trae
     un array `historial` con fecha real de cada cambio de estado) y usa
     la fecha del cambio MÁS RECIENTE a ese estado como `fecha_estado`
     corregida — la fecha real, no una copia de un valor viejo ni una
     fecha inventada. Si el estado sigue sin resolverse, solo actualiza
     el texto (como ya hacía el refresco en vivo) y lo vuelve a intentar
     al día siguiente.

Candidatos: cualquier envío con `estado` NO final cuya `fecha_mercadopacks`
ya cayó fuera de la ventana de 3 días del refresco en vivo (mismo corte
que `RANGO_DIAS_LIVE` de `vincular_choferes_envios.py`) — a diferencia de
`backfill_estado_fallidos_viejos.py` (que solo mira Fallidos/Cambios),
esto cubre CUALQUIER envío de CUALQUIER cliente, porque el bug de
`fecha_estado` no es específico de Fallidos.

Uso:
    python backfill_fecha_estado_viejos.py [--dry-run]

Necesita: LIGHTDATA_USER, LIGHTDATA_PASS, SUPABASE_URL,
SUPABASE_SERVICE_ROLE_KEY (entorno o scripts/.env).
"""

import os
import sys
import time
from datetime import datetime, timedelta, timezone

from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from vincular_choferes_envios import (  # noqa: E402
    FILTROS_DEFAULT, COLUMNAS_DEFAULT, LIGHTDATA_URL, LIGHTDATA_ENDPOINT_ENVIOS,
    TIMEOUT_MS, texto_estado, texto_o_none, entero_o_none,
)
from sincronizar_lightdata import _jquery_param, con_reintentos  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "fallidos_y_cambios"))
from backfill_estado_fallidos_viejos import consultar_tracking  # noqa: E402

load_dotenv()

LIGHTDATA_ENDPOINT_DETALLE = LIGHTDATA_URL + "modules/envios/alta/controlador.php"
LOTE_RPC = 500

# Mismo valor que RANGO_DIAS_LIVE (default) de vincular_choferes_envios.py
# -- ese script ya refresca en vivo, cada 10 min, todo lo que caiga en esta
# ventana (por fecha_mercadopacks, "Fecha MercadoPacks" en Lightdata).
RANGO_DIAS_LIVE_REFERENCIA = 3

# "Cerrado" en la terminología de Lightdata (ver lightdata_api_envios.md
# §4.1) + Cancelado/Rechazado -- una vez acá, no tiene sentido seguir
# re-chequeando el envío todos los días. Grafía EXACTA tal como está en
# los datos reales (verificado contra producción 2026-11-30) -- a
# diferencia del resto del script, acá no se puede comparar por
# `upper()` porque este filtro va server-side (PostgREST `.not_.in_`
# compara el texto tal cual, sin normalizar mayúsculas).
ESTADOS_FINALES_EXACTOS = [
    "Entregado", "Entregado 2DA visita", "Cancelado",
    "Devuelto al cliente", "Rechazado por el comprador",
]
ESTADOS_FINALES = {e.upper() for e in ESTADOS_FINALES_EXACTOS}

# Bug real 2026-11-30 (encontrado armando este mismo script): PostgREST
# tiene un tope de 1000 filas por request (`db-max-rows`) -- sin paginar,
# `obtener_candidatos()` devolvía solo 29 candidatos en vez de los ~875
# reales (se quedaba con los primeros 1000 envíos por fecha_mercadopacks,
# de los cuales casi todos ya estaban en un estado final). Se pagina con
# `.range()` hasta agotar los resultados.
TAM_PAGINA = 1000


def _fecha_art_hoy():
    return (datetime.now(timezone.utc) + timedelta(hours=-3)).date()


def _paginar(sb, construir_query):
    """Pagina con `.range()` una consulta de Supabase hasta agotar los
    resultados -- ver bug real de abajo (29 vs 875)."""
    filas = []
    desde = 0
    while True:
        pagina = construir_query(sb).range(desde, desde + TAM_PAGINA - 1).execute().data
        filas.extend(pagina)
        if len(pagina) < TAM_PAGINA:
            break
        desde += TAM_PAGINA
    return filas


def obtener_candidatos(sb):
    """Bug real 2026-12-01 (encontrado al validar la primera corrida en
    producción): filtrar acá por "estado todavía no final" se comía
    justo los casos que más hacía falta arreglar -- un envío puede llegar
    a un estado final por OTRO camino (ej. `backfill_estado_fallidos_
    viejos.py`, que SÍ actualiza el texto de `estado` pero nunca
    `fecha_estado`) mientras seguía fuera del radar de este script. Dos
    envíos de prueba reales (1226794, 1227630) confirmaron el problema:
    ya estaban en "Entregado 2DA visita" cuando este script corrió, así
    que `obtener_candidatos()` los excluía, y su `fecha_estado` seguía
    congelada en una fecha vieja para siempre.

    Fix: separar en dos conjuntos con semántica distinta, ninguno
    filtra por estado SIN ANTES haber mirado la fecha de corte una
    sola vez por envío:

    1. "Franja de borde" -- TODO envío cuya `fecha_mercadopacks` es
       EXACTAMENTE el día que hoy sale de la ventana de `RANGO_DIAS_LIVE`
       días (sin importar su estado actual). Es el único día en que un
       envío puede pasar de "vigilado en vivo" a "fuera de radar" sin que
       nada haya vuelto a revisar su fecha_estado -- revisarlo ese día
       puntual, pase lo que pase con su estado, cierra el hueco de raíz
       sin tener que re-chequear el historial completo todos los días.
    2. "Viejos pendientes" -- envíos con `fecha_mercadopacks` ANTERIOR a
       esa franja Y que siguen sin estado final -- se los sigue vigilando
       todos los días hasta que se resuelvan (igual criterio que antes).

    Cada envío pasa por (1) una única vez en toda su vida (un solo día
    calendario coincide con la franja de borde); si ya se resolvió ese
    día, corrige fecha_estado y nunca más se lo vuelve a tocar. Si sigue
    pendiente, cae en (2) y se lo sigue revisando a diario -- pero (2) por
    sí solo ya excluye a los finales, así que no hay doble trabajo.
    """
    # `fecha_mercadopacks` es timestamptz guardada en medianoche ART (ej.
    # 2026-11-12 03:00 UTC = 2026-11-12 00:00 ART) -- comparar con un
    # string de fecha "pelado" (`.eq("fecha_mercadopacks", "2026-11-27")`)
    # lo castea a medianoche en el timezone de la CONEXIÓN (UTC acá, ver
    # bug ya documentado para `::date` en reglas_de_negocio.md), nunca
    # matchea contra el valor real guardado en ART. Se arma el rango
    # explícito con el offset -03:00, mismo criterio que el resto del
    # proyecto.
    def _medianoche_art(fecha):
        return f"{fecha.isoformat()}T00:00:00-03:00"

    hoy = _fecha_art_hoy()
    dia_borde = hoy - timedelta(days=RANGO_DIAS_LIVE_REFERENCIA)

    filas_borde = _paginar(sb, lambda sb: (
        sb.table("envios").select("id_interno,tracking,estado")
        .gte("fecha_mercadopacks", _medianoche_art(dia_borde))
        .lt("fecha_mercadopacks", _medianoche_art(dia_borde + timedelta(days=1)))
    ))
    filas_pendientes = _paginar(sb, lambda sb: (
        sb.table("envios").select("id_interno,tracking,estado")
        .lt("fecha_mercadopacks", _medianoche_art(dia_borde))
        .not_.in_("estado", ESTADOS_FINALES_EXACTOS)
    ))

    candidatos = {}
    for fila in filas_borde + filas_pendientes:
        if fila.get("tracking"):
            candidatos[fila["id_interno"]] = fila["tracking"]
    return candidatos


def _parsear_fecha_historial(fecha_str):
    """Formato real de `historial[].fecha`: 'dd/mm/yyyy HH:MM' (ver
    ejemplo relevado 2026-11-30). Mismo criterio de offset ART fijo
    (-03:00) que el resto del proyecto."""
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


def main():
    dry_run = "--dry-run" in sys.argv[1:]

    usuario = os.environ.get("LIGHTDATA_USER")
    clave = os.environ.get("LIGHTDATA_PASS")
    if not usuario or not clave:
        sys.exit("Faltan LIGHTDATA_USER / LIGHTDATA_PASS.")

    url = os.environ["SUPABASE_URL"]
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    sb = create_client(url, key)

    candidatos = obtener_candidatos(sb)
    print(f"{len(candidatos)} envíos candidatos (estado no final, fecha_mercadopacks fuera de "
          f"la ventana de {RANGO_DIAS_LIVE_REFERENCIA} días del refresco en vivo).")

    if not candidatos:
        print("Nada para actualizar.")
        return

    from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

    def hacer_login_y_consultar():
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
                try:
                    page.get_by_role("button", name="OK").click(timeout=5000)
                except PlaywrightTimeoutError:
                    pass
                page.get_by_role("link", name="local_shipping Envios").wait_for()

                actualizaciones = []
                no_encontrados = []
                corregidos_fecha = 0
                for i, (id_interno, tracking) in enumerate(candidatos.items(), start=1):
                    resultado = consultar_tracking(page, tracking, id_interno)
                    if resultado is None:
                        no_encontrados.append(tracking)
                        continue
                    fila, tiene_logistica = resultado
                    estado_texto = texto_estado(fila.get("estado_envio"))
                    actualizacion = {
                        "id_interno": id_interno,
                        "logistica_inversa_real": tiene_logistica,
                        "estado": estado_texto,
                        "estado_ml": texto_o_none(fila.get("estadoml")),
                        "did_cliente": entero_o_none(fila.get("didCliente")),
                        "fecha_estado": None,
                    }
                    didcadete = fila.get("didcadete")
                    if didcadete and str(didcadete) != "0":
                        actualizacion["chofer_lightdata_id"] = int(float(didcadete))
                    if (estado_texto or "").strip().upper() in ESTADOS_FINALES:
                        codigo = texto_o_none(fila.get("estado_envio"))
                        fecha_real = obtener_fecha_estado_real(page, id_interno, codigo) if codigo else None
                        if fecha_real:
                            actualizacion["fecha_estado"] = fecha_real
                            corregidos_fecha += 1
                    actualizaciones.append(actualizacion)
                    if i % 25 == 0:
                        print(f"  consultados {i}/{len(candidatos)}")
                return actualizaciones, no_encontrados, corregidos_fecha
            finally:
                context.close()
                browser.close()

    print("Consultando Lightdata, un tracking a la vez (puede tardar varios minutos)...")
    inicio = time.monotonic()
    actualizaciones, no_encontrados, corregidos_fecha = con_reintentos(hacer_login_y_consultar)
    print(f"Listo en {time.monotonic() - inicio:.1f}s. {len(actualizaciones)} actualizaciones "
          f"({corregidos_fecha} con fecha_estado corregida), {len(no_encontrados)} no encontrados.")
    if no_encontrados:
        print("  No encontrados:", ", ".join(no_encontrados[:20]))

    if dry_run:
        print("(--dry-run: no se escribió nada en Supabase)")
        for a in actualizaciones[:20]:
            print(" ", a)
        return

    if not actualizaciones:
        print("Nada para actualizar.")
        return

    for i in range(0, len(actualizaciones), LOTE_RPC):
        lote = actualizaciones[i:i + LOTE_RPC]
        sb.rpc("actualizar_envio_lightdata_historico_lote", {"filas": lote}).execute()
        print(f"  actualizados {min(i + LOTE_RPC, len(actualizaciones))}/{len(actualizaciones)}")

    print("Listo.")


if __name__ == "__main__":
    main()
