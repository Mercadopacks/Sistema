"""
backfill_fecha_estado_retroactivo.py
------------------------------------
Backfill de UNA SOLA VEZ (no es un cron) para limpiar el historial de
`envios.fecha_estado` desactualizada que quedó ANTES de que existiera
`backfill_fecha_estado_viejos.py` (el cron diario que corrige esto de acá
en adelante — ver su docstring para la explicación completa del bug raíz,
2026-11-28/29/30, y `reglas_de_negocio.md` changelog 2026-12-01).

Por qué un script aparte en vez de simplemente ampliar la ventana del
cron diario: revisar un envío a la vez contra Lightdata (como hace el
cron) tarda ~1.5-3s — barrer varias semanas de historial así tardaría
días, no minutos (medido: ~57.000 envíos en las últimas 3 semanas).

En vez de eso, este script usa la MISMA consulta masiva de Lightdata que
ya usamos para diagnosticar el problema (500 filas por página, rapidísima)
para traer, de una sola vez, la lista de `did` que Lightdata confirma que
llegaron a un estado final (Entregado, Entregado 2da visita, Cancelado,
Devuelto al cliente, Rechazado por el comprador) con `tipo_fecha=15`
("Fecha último movimiento") dentro del rango pedido — la fecha real,
según Lightdata, de CUALQUIER cambio a esos estados. Compara ese conjunto
contra lo que ya tenemos en `envios` (mismo estado final + `fecha_estado`
en ese mismo rango) y SOLO para la diferencia (lo que no coincide en
ambos lados) hace la consulta cara de detalle (`historial`) para corregir
`fecha_estado` con el valor real — igual que el cron diario, pero
aplicado a un conjunto ya acotado por la comparación masiva en vez de a
todo el historial envío por envío.

Uso:
    python backfill_fecha_estado_retroactivo.py --desde 2026-11-09 --hasta 2026-11-28 [--dry-run]

--desde/--hasta: rango a revisar (recomendado: desde el día más viejo con
datos hasta el día antes de donde ya cubre el cron diario — no hace falta
solaparse con la franja que ya vigila `backfill_fecha_estado_viejos.py`,
aunque no pasa nada si se solapa, simplemente no va a encontrar diferencia
ahí).

Necesita: LIGHTDATA_USER, LIGHTDATA_PASS, SUPABASE_URL,
SUPABASE_SERVICE_ROLE_KEY (entorno o scripts/.env).
"""

import argparse
import os
import sys
import time
from datetime import datetime, timedelta

from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from vincular_choferes_envios import LIGHTDATA_URL, LIGHTDATA_ENDPOINT_ENVIOS, TIMEOUT_MS  # noqa: E402
from sincronizar_lightdata import _jquery_param, con_reintentos  # noqa: E402
from backfill_fecha_estado_viejos import (  # noqa: E402
    ESTADOS_FINALES_EXACTOS, obtener_fecha_estado_real, _fecha_art_hoy,
)

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "fallidos_y_cambios"))
from backfill_estado_fallidos_viejos import consultar_tracking  # noqa: E402

load_dotenv()

# Códigos de estado de lightdata_api_envios.md §4.1 -- mismo orden que
# ESTADOS_FINALES_EXACTOS.
CODIGOS_FINALES = {"5", "9", "8", "14", "15"}

COLUMNAS_MINIMAS = [{"id": 0, "CDB": c, "checked": True, "orden": ""} for c in
                    ["tracking", "estado_envio", "nombre_fantasia"]]


def _traer_dids_lightdata(page, fecha_desde_ddmmyyyy, fecha_hasta_ddmmyyyy):
    """Trae TODOS los `did` de envíos cuyo último movimiento a un estado
    final cayó en el rango pedido -- consulta masiva (500/página), no por
    tracking."""
    filtros = {
        "asignado": "2", "nombrecliente": "", "codigocliente": "", "nombre": "", "cp": "",
        "estado": ",".join(sorted(CODIGOS_FINALES)), "origen_entrega": "", "logisticaInversa": "2",
        "fecha_desde": fecha_desde_ddmmyyyy, "fecha_hasta": fecha_hasta_ddmmyyyy,
        "zonasdeentrega": "", "origen": "",
        "cadete": "", "idml": "", "idml_tipo": "coincidencia",
        "seguimiento_eflet_tipo": "coincidencia", "seguimiento_eflet": "",
        "tracking_number": "", "tracking_number_tipo": "coincidencia",
        "tipo_fecha": "15",  # Fecha último movimiento
        "domicilio": "0", "servicio": "", "andreani_numero": "",
        "obs": "2", "turbo": "", "tipoClientes": 1, "fotos": "2", "deposito": "",
        "cobranzas": "2", "metodo": "",
    }
    dids = set()
    pagina = 1
    total = 1
    while pagina <= total:
        payload = {"cantxpagina": 500, "pagina": pagina, "excel": 0,
                   "filtros": filtros, "columnas": COLUMNAS_MINIMAS, "elim": 0, "historico": False}
        resp = page.request.post(
            LIGHTDATA_ENDPOINT_ENVIOS,
            data=_jquery_param(payload),
            headers={"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                      "X-Requested-With": "XMLHttpRequest"},
            timeout=60_000,
        )
        cuerpo = resp.json()
        if not cuerpo.get("estadoLogin", True):
            raise RuntimeError("Sesión expirada")
        filas = cuerpo.get("rows") or []
        if isinstance(filas, dict):
            filas = list(filas.values())
        for fila in filas:
            if fila.get("did"):
                dids.add(str(fila["did"]))
        total = cuerpo.get("totalPaginas", 1) or 1
        print(f"  Lightdata: página {pagina}/{total} ({len(filas)} filas)")
        pagina += 1
    return dids


def obtener_dids_nuestra_base(sb, fecha_desde, fecha_hasta):
    """Envíos que YA tenemos marcados como finales con fecha_estado en el
    rango pedido -- nuestra creencia actual, a comparar contra Lightdata."""
    desde_art = f"{fecha_desde.isoformat()}T00:00:00-03:00"
    hasta_art = f"{(fecha_hasta + timedelta(days=1)).isoformat()}T00:00:00-03:00"
    filas = []
    desde = 0
    while True:
        pagina = (
            sb.table("envios").select("id_interno,tracking")
            .in_("estado", ESTADOS_FINALES_EXACTOS)
            .gte("fecha_estado", desde_art)
            .lt("fecha_estado", hasta_art)
            .range(desde, desde + 999)
            .execute()
            .data
        )
        filas.extend(pagina)
        if len(pagina) < 1000:
            break
        desde += 1000
    return {f["id_interno"]: f["tracking"] for f in filas if f.get("tracking")}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--desde", required=True, help="YYYY-MM-DD")
    parser.add_argument("--hasta", required=True, help="YYYY-MM-DD")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    fecha_desde = datetime.strptime(args.desde, "%Y-%m-%d").date()
    fecha_hasta = datetime.strptime(args.hasta, "%Y-%m-%d").date()
    if fecha_desde > fecha_hasta:
        sys.exit("--desde no puede ser posterior a --hasta.")

    # Etapa 2 (2026-12-08, plan Fase 0.2, punto 4 de concurrencia): este
    # script NUNCA procesa el día de hoy (calendario de Argentina) -- es
    # la única franja sin protección contra pisarse con el refresco en
    # vivo de cada 10 min (vincular_choferes_envios.py), que sí lo tiene
    # cubierto. No es un lock -- es que este script, corrido a mano,
    # directamente no toca lo que ya es responsabilidad de otro proceso.
    hoy_art = _fecha_art_hoy()
    if fecha_hasta >= hoy_art:
        recortada = hoy_art - timedelta(days=1)
        print(f"Aviso: se pidió incluir hoy ({hoy_art}) -- se recorta el rango a hasta {recortada} "
              f"(hoy ya lo cubre el refresco en vivo, no este script).")
        fecha_hasta = recortada
        if fecha_desde > fecha_hasta:
            sys.exit("Nada para procesar: el rango quedó vacío después de recortar.")

    usuario = os.environ.get("LIGHTDATA_USER")
    clave = os.environ.get("LIGHTDATA_PASS")
    if not usuario or not clave:
        sys.exit("Faltan LIGHTDATA_USER / LIGHTDATA_PASS.")
    url = os.environ["SUPABASE_URL"]
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    sb = create_client(url, key)

    print(f"Comparando {fecha_desde} a {fecha_hasta}...")
    print("Consultando nuestra base...")
    ids_base = obtener_dids_nuestra_base(sb, fecha_desde, fecha_hasta)
    print(f"  {len(ids_base)} envíos finales según nuestra base en ese rango.")

    from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

    def hacer_login():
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

                print("Consultando Lightdata (masivo)...")
                dids_lightdata = _traer_dids_lightdata(
                    page, fecha_desde.strftime("%d/%m/%Y"), fecha_hasta.strftime("%d/%m/%Y"),
                )
                print(f"  {len(dids_lightdata)} envíos finales según Lightdata en ese rango.")

                solo_base = set(ids_base) - dids_lightdata
                solo_lightdata = dids_lightdata - set(ids_base)
                a_corregir = solo_base | solo_lightdata
                print(f"Diferencia a corregir: {len(a_corregir)} "
                      f"({len(solo_base)} mal fechados de nuestro lado, "
                      f"{len(solo_lightdata)} que Lightdata confirma y no reflejamos)")

                # Necesitamos el tracking de los que están "solo_lightdata"
                # (no vienen en ids_base) -- los pedimos a nuestra base.
                faltantes_tracking = solo_lightdata - set(ids_base)
                tracking_extra = {}
                if faltantes_tracking:
                    for i in range(0, len(faltantes_tracking), 500):
                        lote = list(faltantes_tracking)[i:i + 500]
                        filas = sb.table("envios").select("id_interno,tracking").in_("id_interno", lote).execute().data
                        for f in filas:
                            if f.get("tracking"):
                                tracking_extra[f["id_interno"]] = f["tracking"]

                todos_trackings = dict(ids_base)
                todos_trackings.update(tracking_extra)

                # Bug real 2026-12-01: con un conjunto de miles de ids (a
                # diferencia de los ~800-900 de los otros backfills), es
                # mucho más probable que Lightdata tire un 503/timeout a
                # mitad de camino -- y `con_reintentos` reinicia TODO desde
                # cero, perdiendo el trabajo ya resuelto si recién se
                # escribe al final. Se escribe a la base EN LOTES a medida
                # que se van resolviendo (salvo --dry-run); si falla
                # después, el reintento vuelve a pedir la diferencia
                # (ahora más chica, porque lo ya corregido ya no aparece)
                # en vez de repetir todo el trabajo.
                LOTE_ESCRITURA = 200
                pendiente_escribir = []
                total_corregidos = 0
                no_encontrados = []
                sin_cambio = []
                marcados_pendientes = 0
                corregidos_fecha_real = 0

                def _volcar_pendientes():
                    nonlocal pendiente_escribir, total_corregidos
                    if pendiente_escribir and not args.dry_run:
                        sb.rpc("actualizar_envio_lightdata_historico_lote", {"filas": pendiente_escribir}).execute()
                    total_corregidos += len(pendiente_escribir)
                    pendiente_escribir = []

                for i, id_interno in enumerate(sorted(a_corregir), start=1):
                    tracking = todos_trackings.get(id_interno)
                    if not tracking:
                        no_encontrados.append(id_interno)
                        continue
                    resultado = consultar_tracking(page, tracking, id_interno)
                    if resultado is None:
                        no_encontrados.append(tracking)
                        continue
                    fila, tiene_logistica = resultado
                    from vincular_choferes_envios import texto_estado, texto_o_none, entero_o_none
                    estado_texto = texto_estado(fila.get("estado_envio"))
                    if (estado_texto or "").strip().upper() not in {e.upper() for e in ESTADOS_FINALES_EXACTOS}:
                        # Cambió de estado entre la consulta masiva y
                        # ahora, o no es realmente un estado final -- no
                        # hay fecha de historial que corregir todavía.
                        sin_cambio.append(id_interno)
                        continue
                    codigo = texto_o_none(fila.get("estado_envio"))
                    fecha_real = obtener_fecha_estado_real(page, id_interno, codigo) if codigo else None
                    if not fecha_real:
                        # Etapa 2: sigue sin resolverse -- se marca para
                        # que el refresco en vivo/el backfill diario lo
                        # vuelva a intentar después, en vez de perder la
                        # oportunidad silenciosamente. No cuenta como
                        # "corrección" real (no se obtuvo la fecha), se
                        # reporta aparte.
                        pendiente_escribir.append({
                            "id_interno": id_interno,
                            "logistica_inversa_real": tiene_logistica,
                            "estado": estado_texto,
                            "estado_ml": texto_o_none(fila.get("estadoml")),
                            "did_cliente": entero_o_none(fila.get("didCliente")),
                            "fecha_estado": None,
                            "fecha_estado_pendiente_verificar": True,
                        })
                        marcados_pendientes += 1
                        continue
                    pendiente_escribir.append({
                        "id_interno": id_interno,
                        "logistica_inversa_real": tiene_logistica,
                        "estado": estado_texto,
                        "estado_ml": texto_o_none(fila.get("estadoml")),
                        "did_cliente": entero_o_none(fila.get("didCliente")),
                        "fecha_estado": fecha_real,
                        "fecha_estado_pendiente_verificar": False,
                    })
                    corregidos_fecha_real += 1
                    if len(pendiente_escribir) >= LOTE_ESCRITURA:
                        _volcar_pendientes()
                    if i % 25 == 0:
                        print(f"  procesados {i}/{len(a_corregir)} ({total_corregidos + len(pendiente_escribir)} escritos, "
                              f"{corregidos_fecha_real} con fecha real hasta ahora)")
                _volcar_pendientes()
                return total_corregidos, no_encontrados, sin_cambio, corregidos_fecha_real, marcados_pendientes
            finally:
                context.close()
                browser.close()

    inicio = time.monotonic()
    total_corregidos, no_encontrados, sin_cambio, corregidos_fecha_real, marcados_pendientes = con_reintentos(hacer_login)
    print(f"\nListo en {time.monotonic() - inicio:.1f}s. {corregidos_fecha_real} con fecha real corregida, "
          f"{marcados_pendientes} marcados para reintentar después (Lightdata no dio la fecha todavía), "
          f"{len(no_encontrados)} no encontrados, {len(sin_cambio)} sin cambio real.")
    if args.dry_run:
        print("(--dry-run: no se escribió nada en Supabase)")
    print("Listo.")


if __name__ == "__main__":
    main()
