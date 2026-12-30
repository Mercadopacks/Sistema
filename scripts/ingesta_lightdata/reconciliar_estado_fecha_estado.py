"""
reconciliar_estado_fecha_estado.py
------------------------------------
Reemplaza a backfill_fecha_estado_viejos.py (que consultaba Lightdata un
tracking a la vez -- lento, ~1.5-3s por envío, con cientos de candidatos
tarda varios minutos). Ver docstring de vincular_choferes_envios.py y
docs/qa_fallidos_estado.md ("Alcance no cubierto"): un barrido por rango
de fechas contra el endpoint EN VIVO (procesar_listado.php) se probó y
cuelga pasados los 3 días -- por eso existían los backfill de a uno.

Hallazgo 2026-12-10 que habilita este reemplazo: el Excel que ya se usa
para la carga diaria normal (descargar_lightdata.py, botón "Exportar", un
camino DISTINTO del endpoint en vivo) SÍ soporta rangos amplios sin
colgarse -- probado en producción: 7 días, 23.934 filas, 42 segundos. Y
trae una columna "Fecha estado" que coincide EXACTO con el historial real
de Lightdata (validado contra un caso real: tracking 48731545882,
entregado 10/12 13:05, la columna del Excel marcó exactamente esa hora) --
no hace falta la consulta de "historial" por envío que hacía el backfill
viejo.

Qué NO cubre este script (se mantiene backfill_estado_fallidos_viejos.py
para esto, con alcance reducido): `chofer_lightdata_id` y
`logistica_inversa_real`. El Excel solo trae el nombre del cadete en
texto libre (no el ID numérico -- bug real 2026-11-18 de adivinar
repartidor por nombre) y el campo "Logistica Inversa" en texto libre sin
curar (bug real 2026-11-19: "No" se contaba como Cambio).

Qué hace:
  1. Descarga 1 Excel de Lightdata con rango Desde=hoy-RANGO_DIAS+1,
     Hasta=hoy (default 7 días -- cubre de sobra el umbral "Revisar" de 5
     días de antigüedad).
  2. Para cada fila con "ID (Interno)", compara `estado`/`fecha_estado`
     contra lo que ya hay en la base.
  3. Actualiza en lote (RPC actualizar_estado_fecha_estado_lote) SOLO los
     id_interno cuyo estado o fecha_estado cambiaron -- los que ya están
     iguales no se tocan (pedido explícito del usuario 2026-12-10, mismo
     criterio que ya usa publicar_supabase.py para no reescribir sin
     necesidad).

Uso:
    python reconciliar_estado_fecha_estado.py [--dry-run] [--rango-dias N]

Necesita: LIGHTDATA_USER, LIGHTDATA_PASS, SUPABASE_URL,
SUPABASE_SERVICE_ROLE_KEY (entorno o scripts/.env).
"""
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import xlrd
from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from descargar_lightdata import LIGHTDATA_URL, TIMEOUT_MS, seleccionar_dia, seleccionar_estado_todos  # noqa: E402
from publicar_supabase import texto_o_none, parsear_fecha, normalizar_id  # noqa: E402
from sincronizar_lightdata import con_reintentos  # noqa: E402

load_dotenv()

CARPETA_SALIDA = Path(__file__).resolve().parent.parent / "datos_crudos"
LOTE = 500
LOTE_CONSULTA_DB = 200  # tamaño de página para los .in_() de lectura, más chico que LOTE por el largo de URL


def _fecha_art_hoy():
    return (datetime.now(timezone.utc) - timedelta(hours=3)).date()


def descargar_rango(usuario, clave, fecha_desde, fecha_hasta):
    """Variante de descargar_lightdata.descargar() con Desde/Hasta
    independientes (esa función siempre pone Desde=Hasta=un solo día).
    Mismo flujo de login/navegación, mismos selectores."""
    from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

    CARPETA_SALIDA.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        context = browser.new_context(accept_downloads=True)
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
            page.get_by_role("link", name="local_shipping Envios").click()
            page.get_by_role("link", name="menu Envios").click()

            page.get_by_role("textbox", name="Fecha desde/hasta").click()
            seleccionar_dia(page, fecha_desde)
            page.get_by_role("button", name="Ok").click()

            page.get_by_role("textbox", name="Hasta", exact=True).click()
            seleccionar_dia(page, fecha_hasta)
            page.get_by_role("button", name="Ok").click()

            try:
                page.get_by_text("×").first.click(timeout=3000)
            except PlaywrightTimeoutError:
                pass

            seleccionar_estado_todos(page)

            page.locator(
                "#envios_listado > .card > .card-content > div > div:nth-child(3) > .row > div > .btn"
            ).first.click()
            # Bug real 2026-12-28: con 2000ms fijos alcanzaba para rangos cortos
            # (hasta 7 días, ya probado), pero con rangos más amplios (ej. ~49
            # días, usado por backfill_estado_fallidos_viejos.py) el modal
            # "Procesando." de Lightdata sigue tapando la pantalla bastante más
            # que eso y el click de "Descargar" fallaba por timeout
            # (".modal-overlay intercepts pointer events"). Se espera a que el
            # modal aparezca y después a que desaparezca, en vez de una espera
            # fija -- escala solo con el tamaño real del rango pedido.
            try:
                page.wait_for_selector(".modal-overlay", state="visible", timeout=3000)
            except PlaywrightTimeoutError:
                pass
            try:
                page.wait_for_selector(".modal-overlay", state="hidden", timeout=180_000)
            except PlaywrightTimeoutError:
                pass

            # Bug real 2026-12-29: la espera del overlay "Procesando." de arriba
            # ya escala con el tamaño del rango, pero esta descarga seguía con
            # un timeout fijo de 120s -- con rangos amplios (ej. los ~51 días
            # que pide backfill_estado_fallidos_viejos.py cuando hay un caso
            # viejo estancado) Lightdata termina de generar el archivo recién
            # después de eso, así que el popup/descarga nunca llegaba a
            # dispararse a tiempo y el script fallaba siempre, no por una
            # falla puntual de red. Mismo criterio que el overlay: dar margen
            # generoso en vez de un número fijo corto.
            with page.expect_download(timeout=300_000) as download_info:
                with page.expect_popup(timeout=300_000) as popup_info:
                    page.locator(
                        "#envios_listado > .card > .card-content > div > div:nth-child(3) > .row > div:nth-child(2) > .btn"
                    ).click()
                popup = popup_info.value
            download = download_info.value
            popup.close()

        except Exception as e:
            captura = Path(__file__).resolve().parent / "error_reconciliar.png"
            try:
                page.screenshot(path=str(captura))
            except Exception:
                pass
            context.close()
            browser.close()
            tipo = "Timeout" if isinstance(e, PlaywrightTimeoutError) else type(e).__name__
            raise RuntimeError(
                f"{tipo} en el flujo de LightData. Captura en {captura}. Error original: {e}"
            )

        nombre = "reconciliar_" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S") + ".xls"
        destino = CARPETA_SALIDA / nombre
        download.save_as(str(destino))

        context.close()
        browser.close()

    return destino


def construir_mapa_canonico():
    """Bug real 2026-12-10: la columna "Estado" del Excel a veces viene en
    minúsculas ("reprogramado por meli") para el MISMO estado que el
    refresco en vivo (vincular_choferes_envios.py, vía texto_estado())
    siempre guarda en Title Case ("Reprogramado por meli") -- mismo caso,
    mismo fecha_estado exacto, pero una comparación de texto ingenua lo
    marca como "cambió" y, peor, si se llega a escribir tal cual rompe el
    matcheo exacto contra parametros_fallidos_mapeo en Fallidos y Cambios.
    Se arma un mapa `estado en minúsculas -> forma canónica` a partir de
    los valores DISTINCT ya existentes en la base (que vienen
    canonicalizados por el resto del pipeline) -- un estado no visto
    todavía se deja tal cual viene del Excel (mismo criterio de "mejor
    esfuerzo" que texto_estado()). Se usa SQL directo (DISTINCT) en vez
    de sb.table().select() porque esto último no dedupea del lado del
    servidor -- con una tabla de decenas de miles de filas, un simple
    select con el tope de 1000 filas de PostgREST podría no cubrir todas
    las variantes de estado que existen."""
    import psycopg2
    conn = psycopg2.connect(os.environ["SUPABASE_DB_URL"])
    try:
        cur = conn.cursor()
        # Si conviven dos variantes en la base, gana la de
        # parametros_fallidos_mapeo (match exacto en Fallidos) y después la
        # más usada; con un DISTINCT sin orden podía ganar la minúscula.
        cur.execute("select estado from parametros_fallidos_mapeo")
        mapa = {estado.lower(): estado for (estado,) in cur.fetchall()}
        cur.execute("select estado from envios where estado is not null group by estado order by count(*) desc")
        for (estado,) in cur.fetchall():
            mapa.setdefault(estado.lower(), estado)
        return mapa
    finally:
        conn.close()


def _filas_crudas(ruta):
    """xlrd en vez de generar_reporte.cargar_export(): el export de
    LightData para rangos amplios marcaba `ignore_workbook_corruption`
    (falso positivo de xlrd con el formato que generaba LightData,
    confirmado 2026-12-10 -- el archivo abría y leía perfecto con esa
    opción, sin necesitar la conversión de respaldo vía LibreOffice que
    usa cargar_export y que no está disponible en todos los entornos).

    Actualizado 2026-12-25: LightData empezó a exportar un .xlsx real
    (formato OOXML/zip) pero sigue nombrando el archivo con extensión
    ".xls" -- xlrd ya no tira el falso positivo de corrupción sino el
    error real "Excel xlsx file; not supported" (xlrd dropeó soporte de
    xlsx hace años). openpyxl, a su vez, decide el formato SOLO por la
    extensión del nombre de archivo (ver `_validate_archive` en
    `openpyxl/reader/excel.py`) y rechaza cualquier ".xls" sin mirar el
    contenido real -- por eso se le pasa un file-like (`open(ruta,"rb")`)
    en vez de la ruta, así salta esa validación por extensión y abre el
    zip de verdad. Mismo criterio de resiliencia que cargar_export: si
    falla con xlrd, se reintenta con openpyxl en vez de asumir que el
    entorno está roto."""
    try:
        wb = xlrd.open_workbook(str(ruta), ignore_workbook_corruption=True)
        sh = wb.sheet_by_index(0)
        return [sh.row_values(i) for i in range(sh.nrows)]
    except Exception as e:
        print(f"[aviso] No se pudo leer con xlrd ({e}); reintentando con openpyxl (LightData cambió el formato del export)...")
        from openpyxl import load_workbook
        with open(ruta, "rb") as f:
            wb = load_workbook(f, read_only=True, data_only=True)
            try:
                ws = wb.worksheets[0]
                return [list(fila) for fila in ws.iter_rows(values_only=True)]
            finally:
                wb.close()


def leer_filas_excel(ruta, mapa_canonico):
    """`mapa_canonico` (ver construir_mapa_canonico()) corrige la casing
    del "Estado" del Excel contra la forma ya usada en la base."""
    filas_crudas = _filas_crudas(ruta)

    fila_encabezado = None
    for i in range(min(10, len(filas_crudas))):
        valores = filas_crudas[i]
        if valores and valores[0] == "ID (Interno)":
            fila_encabezado = i
            break
    if fila_encabezado is None:
        raise RuntimeError(f"No se encontró la fila de encabezado 'ID (Interno)' en {ruta}")

    encabezados = filas_crudas[fila_encabezado]
    idx = {h: i for i, h in enumerate(encabezados) if h}

    filas = []
    for r in range(fila_encabezado + 1, len(filas_crudas)):
        valores = filas_crudas[r]
        id_interno = normalizar_id(valores[idx["ID (Interno)"]] if idx.get("ID (Interno)") is not None else None)
        if not id_interno:
            continue
        estado = texto_o_none(valores[idx["Estado"]]) if "Estado" in idx else None
        if estado:
            estado = mapa_canonico.get(estado.lower(), estado)
        filas.append({
            "id_interno": id_interno,
            "estado": estado,
            "fecha_estado": parsear_fecha(valores[idx["Fecha estado"]]) if "Fecha estado" in idx else None,
        })
    return filas


def _normalizar_para_comparar(fecha_iso):
    """ISO con offset -03:00 (lo que arma parsear_fecha) o lo que devuelva
    PostgREST (típicamente con offset +00:00) -- se comparan como
    instantes reales (datetime consciente de zona), no como texto, para
    no marcar 'cambió' por una diferencia de formato de la misma hora."""
    if not fecha_iso:
        return None
    try:
        return datetime.fromisoformat(fecha_iso).astimezone(timezone.utc)
    except ValueError:
        return None


def obtener_candidatos_db(sb, ids):
    actuales = {}
    for i in range(0, len(ids), LOTE_CONSULTA_DB):
        lote_ids = ids[i:i + LOTE_CONSULTA_DB]
        data = sb.table("envios").select("id_interno,estado,fecha_estado").in_("id_interno", lote_ids).execute().data
        for fila in data:
            actuales[fila["id_interno"]] = fila
    return actuales


def main():
    dry_run = "--dry-run" in sys.argv[1:]
    rango_dias = 7
    if "--rango-dias" in sys.argv[1:]:
        idx_arg = sys.argv.index("--rango-dias")
        rango_dias = int(sys.argv[idx_arg + 1])

    usuario = os.environ.get("LIGHTDATA_USER")
    clave = os.environ.get("LIGHTDATA_PASS")
    if not usuario or not clave:
        sys.exit("Faltan LIGHTDATA_USER / LIGHTDATA_PASS.")
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        sys.exit("Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.")
    sb = create_client(url, key)

    hoy = _fecha_art_hoy()
    desde = hoy - timedelta(days=rango_dias - 1)
    print(f"Descargando Excel de LightData: {desde} a {hoy} ({rango_dias} días)...")

    t0 = time.monotonic()
    ruta = con_reintentos(lambda: descargar_rango(usuario, clave, desde, hoy))
    print(f"Descarga lista en {time.monotonic()-t0:.1f}s: {ruta}")

    mapa_canonico = construir_mapa_canonico()
    print(f"{len(mapa_canonico)} formas canónicas de estado conocidas en la base.")

    filas_excel = leer_filas_excel(ruta, mapa_canonico)
    print(f"{len(filas_excel)} filas con ID (Interno) en el Excel.")

    ids = [f["id_interno"] for f in filas_excel]
    actuales = obtener_candidatos_db(sb, ids)
    print(f"{len(actuales)}/{len(ids)} ids ya existen en la base (el resto son altas que maneja el pipeline normal, no este script).")

    cambios = []
    for f in filas_excel:
        actual = actuales.get(f["id_interno"])
        if actual is None:
            continue  # alta nueva: no es responsabilidad de este reconciliador
        estado_cambio = (f["estado"] or None) != (actual.get("estado") or None)
        fecha_cambio = _normalizar_para_comparar(f["fecha_estado"]) != _normalizar_para_comparar(actual.get("fecha_estado"))
        if estado_cambio or fecha_cambio:
            cambios.append({"id_interno": f["id_interno"], "estado": f["estado"], "fecha_estado": f["fecha_estado"]})

    print(f"{len(cambios)} envíos con estado/fecha_estado desactualizado en la base.")
    if dry_run:
        print("(--dry-run: no se escribió nada en Supabase)")
        for c in cambios[:30]:
            print(" ", c)
        return

    if not cambios:
        print("Nada para actualizar.")
        return

    for i in range(0, len(cambios), LOTE):
        lote = cambios[i:i + LOTE]
        sb.rpc("actualizar_estado_fecha_estado_lote", {"filas": lote}).execute()
        print(f"  actualizados {min(i + LOTE, len(cambios))}/{len(cambios)}")

    print("Listo.")


if __name__ == "__main__":
    main()
