"""
backfill_estado_fallidos_viejos.py
------------------------------------
Corre varias veces por día desde el cron (.github/workflows/backfill_fallidos_diario.yml,
agregado 2026-11-20) para mantener al día los casos de Fallidos y Cambios
que quedan fuera de los 3 días que cubre el refresco en vivo normal
(`vincular_choferes_envios.py`, `RANGO_DIAS_LIVE`).

Actualiza `chofer_lightdata_id`/`logistica_inversa_real` de los candidatos y
`estado`/`fecha_estado` de todo envío sin entregar fuera de esa ventana. Bug
real 2026-12-30 (426A, Ecommerce Lab): el estado dependía solo de
`reconciliar_estado_fecha_estado.py` (1 vez por día, últimos 7 días), así que
un envío entregado al 4to día seguía como pendiente hasta el día siguiente.

Arma la lista de candidatos DESDE NUESTRA PROPIA BASE (los que hoy están
en `parametros_fallidos_mapeo`, tienen `logistica_inversa_real=true`, están
"Estancados en planta" con chofer asignado, o con caso pendiente en
`fallidos_seguimiento` — el mismo criterio que usa `cargarFallidos()` en el
frontend) y los cruza contra Excel(s) de Lightdata (mismo mecanismo bulk que
ya usa `reconciliar_estado_fecha_estado.py`) pedidos en tandas de
`RANGO_DIAS_POR_TANDA` días que cubren todo el rango de fechas de los
candidatos actuales -- nunca 1 consulta por tracking ni por día (pedido
2026-12-29, ver `feedback_scripts_bulk_insert.md`: las corridas masivas van por
archivo/bulk desde el arranque).

Trade-off ACEPTADO explícitamente por el usuario 2026-12-29: el Excel de
Lightdata NO trae el ID numérico del repartidor (`didcadete`), solo el
nombre en texto libre ("Cadete") -- así que acá el chofer se cruza por
NOMBRE NORMALIZADO contra `choferes_roster`/`lightdata_usuarios`, no por
ID exacto como hace el refresco en vivo (`vincular_choferes_envios.py`).
Esto reintroduce el riesgo del bug real 2026-11-18 ("Fiorella  Souza",
nombres duplicados/con espacios) -- se mitiga, pero no se elimina, así:
cualquier nombre normalizado que matchee a MÁS DE UN `lightdata_id`
distinto (homónimos) se trata como ambiguo y se deja SIN TOCAR el chofer
ya guardado (mismo criterio de "mejor no actualizar que actualizar mal"
que ya usa el resto de este pipeline), nunca se adivina.

`logistica_inversa_real` tampoco es un flag confiable en el Excel (columna
"Logistica Inversa" en texto libre, bug real 2026-11-19: "No" contado como
Cambio) -- se aproxima con la misma heurística ya usada en el frontend
(`tieneLogisticaInversaReal` en fallidos.js): vacío/"no"/"n/a" = false,
cualquier otra cosa = true. Mismo nivel de confianza "mejor esfuerzo" que
el resto del sistema acepta para este campo fuera de la ventana en vivo.

Uso:
    python backfill_estado_fallidos_viejos.py [--dry-run]

Necesita: LIGHTDATA_USER, LIGHTDATA_PASS, SUPABASE_URL,
SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL (entorno o scripts/.env).
"""

import os
import sys
import time
import unicodedata
from datetime import datetime, timedelta, timezone

import psycopg2
from dotenv import load_dotenv
from supabase import create_client

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "ingesta_lightdata"))
from publicar_supabase import texto_o_none, normalizar_id, parsear_fecha  # noqa: E402
from reconciliar_estado_fecha_estado import descargar_rango, _filas_crudas, construir_mapa_canonico, _normalizar_para_comparar  # noqa: E402
from sincronizar_lightdata import con_reintentos  # noqa: E402

load_dotenv()

LOTE_RPC = 500
PAGINA_LECTURA = 1000  # tope de PostgREST: sin paginar, el resto se pierde sin error

ESTADOS_FINALES = ["Entregado", "Entregado 2DA visita", "Devuelto al cliente"]

# Mismo valor que el default de RANGO_DIAS_LIVE en vincular_choferes_envios.py
# (ese script ya refresca en vivo, cada 10 min, todo lo que caiga en esta
# ventana) — no es una variable de entorno acá porque este cron no se corre
# con otro valor, a diferencia del otro script.
RANGO_DIAS_LIVE_REFERENCIA = 3

# Bug real 2026-12-29: pedir 1 solo Excel para TODO el rango de candidatos
# (puede ser de meses, si queda un caso viejo estancado) hace que Lightdata
# devuelva directo "Error al actualizar" al generar el archivo -- no es un
# timeout nuestro, el popup de error aparece en el browser real (ver
# error_reconciliar.png). Con tandas de 14 días también falla (esta vez con
# timeout puro, reproducible, no error inmediato) en semanas de mucho
# volumen (23/11-06/12: Black Friday/Cyber Monday + previa de Navidad) --
# 14 días no es un tamaño seguro en general, varía con el volumen real de
# cada rango. El propio docstring de reconciliar_estado_fecha_estado.py ya
# deja probado en producción que 7 días/23.934 filas anda bien (42s) -- se
# usa ESE tamaño ya probado en vez de uno más grande sin validar.
RANGO_DIAS_POR_TANDA = 7

# Tope de seguridad para el rango del Excel si por algún motivo no hay
# NINGÚN candidato con fecha propia (nunca debería pasar en la práctica,
# `fecha_mercadopacks` no es un campo opcional de `envios`).
RANGO_DIAS_MAXIMO_RESPALDO = 90


def _fecha_art_hoy():
    return (datetime.now(timezone.utc) + timedelta(hours=-3)).date()


def _leer_todo(armar_consulta):
    filas = []
    while True:
        pagina = armar_consulta().order("id_interno") \
            .range(len(filas), len(filas) + PAGINA_LECTURA - 1).execute().data
        filas += pagina
        if len(pagina) < PAGINA_LECTURA:
            return filas


def _es_viejo(fecha_mercadopacks):
    if not fecha_mercadopacks:
        return True
    fecha = datetime.strptime(fecha_mercadopacks[:10], "%Y-%m-%d").date()
    return fecha < _fecha_art_hoy() - timedelta(days=RANGO_DIAS_LIVE_REFERENCIA - 1)


def obtener_sin_entregar():
    """id_interno -> fila de los envíos que ya no toca el refresco en vivo y
    que en la base todavía no figuran entregados ni devueltos. SQL directo:
    por PostgREST este filtro corta por statement timeout."""
    conn = psycopg2.connect(os.environ["SUPABASE_DB_URL"])
    try:
        cur = conn.cursor()
        cur.execute("""select id_interno, tracking, estado, fecha_estado, fecha_mercadopacks
                       from envios where estado is null or estado <> all(%s)""", (ESTADOS_FINALES,))
        filas = [{
            "id_interno": i, "tracking": t, "estado": e,
            "fecha_estado": fe and fe.isoformat(), "fecha_mercadopacks": fm and fm.isoformat(),
        } for i, t, e, fe, fm in cur.fetchall()]
    finally:
        conn.close()
    return {f["id_interno"]: f for f in filas if _es_viejo(f["fecha_mercadopacks"])}


def calcular_cambios_estado(sin_entregar, filas_por_id, mapa_canonico):
    cambios = []
    for id_interno, actual in sin_entregar.items():
        fila = filas_por_id.get(id_interno)
        if not fila or not fila["estado"] or not fila["fecha_estado"]:
            continue
        estado = mapa_canonico.get(fila["estado"].lower(), fila["estado"])
        if estado != actual["estado"] or \
                _normalizar_para_comparar(fila["fecha_estado"]) != _normalizar_para_comparar(actual.get("fecha_estado")):
            cambios.append({"id_interno": id_interno, "estado": estado, "fecha_estado": fila["fecha_estado"]})
    return cambios


def obtener_candidatos(sb):
    mapeo = sb.table("parametros_fallidos_mapeo").select("estado").execute().data
    estados = [m["estado"] for m in mapeo if m["estado"] != "A retirar"]

    # Bug real 2026-11-28: esta función no filtraba por fecha — volvía a
    # consultar en Lightdata TODOS los envíos en estado Fallido/Cambio o con
    # logistica_inversa_real=true, incluidos los de hoy/ayer/anteayer que
    # `vincular_choferes_envios.py` ya refresca solo cada 10 minutos. Medido
    # en vivo: ~44% de los candidatos de un día cualquiera caían dentro de
    # esa ventana — duplicaba consultas a Lightdata para nada y casi
    # duplicaba el tiempo de corrida. Se agrega el mismo corte de fecha que
    # ya usa el refresco en vivo, para que este backfill solo procese lo que
    # de verdad quedó afuera de esa ventana.
    columnas = "id_interno,tracking,fecha_mercadopacks"
    por_estado = _leer_todo(lambda: sb.table("envios").select(columnas).in_("estado", estados))
    por_logistica = _leer_todo(lambda: sb.table("envios").select(columnas).eq("logistica_inversa_real", True))

    # Bug real 2026-12-29 (tracking 21124, Doña Huana): "En planta de
    # procesamiento" + chofer asignado ("Estancado", agregado 2026-12-23 en
    # fallidos.js/fallidos_pantalla_datos -- el chofer lo retiró pero nunca
    # lo marcó "en camino" en Lightdata) NO está en `parametros_fallidos_mapeo`
    # (esa tabla solo tiene los estados de Fallido/Cambio) -- así que estos
    # casos nunca entraban acá como candidatos. Si además caen fuera de los
    # `RANGO_DIAS_LIVE_REFERENCIA` días del refresco en vivo, quedaban con su
    # `chofer_lightdata_id` desactualizado PARA SIEMPRE: nada volvía a
    # consultarle a Lightdata por ellos, aunque Lightdata ya los hubiera
    # reasignado (o desasignado) varias veces desde entonces.
    por_estancado = _leer_todo(lambda: sb.table("envios").select(columnas)
                               .eq("estado", "En planta de procesamiento").not_.is_("chofer_lightdata_id", "null"))

    seg_pendientes = sb.table("fallidos_seguimiento").select("id_interno").eq("estatus", "pendiente").execute().data
    ids_seguimiento = {s["id_interno"] for s in seg_pendientes}
    por_seguimiento = []
    if ids_seguimiento:
        # Los casos con seguimiento manual pendiente se revisan siempre,
        # sin importar la fecha: son casos puntuales que alguien marcó para
        # volver a chequear, no el barrido general de Fallidos/Cambios.
        por_seguimiento = sb.table("envios").select("id_interno,tracking,fecha_mercadopacks").in_("id_interno", list(ids_seguimiento)).execute().data

    # `fecha_mercadopacks` de cada candidato viaja junto con el tracking --
    # define el rango del Excel que se pide más abajo en main().
    candidatos = {}
    for fila in por_estado + por_logistica + por_estancado:
        if fila.get("tracking") and _es_viejo(fila.get("fecha_mercadopacks")):
            candidatos[fila["id_interno"]] = {"tracking": fila["tracking"], "fecha_mercadopacks": fila.get("fecha_mercadopacks")}
    for fila in por_seguimiento:
        if fila.get("tracking"):
            candidatos[fila["id_interno"]] = {"tracking": fila["tracking"], "fecha_mercadopacks": fila.get("fecha_mercadopacks")}
    return candidatos


def _normalizar_para_match(s):
    """Mismo criterio que `normalizarParaMatch()` en fallidos.js: saca
    acentos, colapsa espacios, minúsculas -- para que "Alejandro  Herrera"
    (doble espacio) matchee contra "Alejandro Herrera"."""
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return " ".join(s.split()).strip().lower()


def _tiene_logistica_inversa_real(valor):
    """Mismo criterio que `tieneLogisticaInversaReal()` en fallidos.js:
    vacío, "no", "n/a" = sin logística inversa real; cualquier otra cosa
    (texto libre sin curar) se toma como que sí la tiene."""
    v = (valor or "").strip().lower()
    return v not in ("", "no", "n/a", "na")


def construir_mapa_nombre_a_lightdata_id(sb):
    """nombre normalizado -> lightdata_id, PERO solo para nombres sin
    ambigüedad: si dos repartidores distintos normalizan al mismo nombre
    (homónimos), ninguno de los dos entra al mapa -- ver docstring del
    módulo, "mejor no actualizar que actualizar mal"."""
    roster = sb.table("choferes_roster").select("nombre,lightdata_id").not_.is_("lightdata_id", "null").execute().data
    respaldo = sb.table("lightdata_usuarios").select("nombre,apellido,lightdata_id").eq("perfil", "Chofer").not_.is_("lightdata_id", "null").execute().data

    pares = [(r["nombre"], r["lightdata_id"]) for r in roster]
    pares += [(f'{r["nombre"]} {r["apellido"]}', r["lightdata_id"]) for r in respaldo]

    mapa = {}
    ambiguos = set()
    for nombre, lid in pares:
        clave = _normalizar_para_match(nombre)
        if not clave:
            continue
        if clave in mapa and mapa[clave] != lid:
            ambiguos.add(clave)
        else:
            mapa[clave] = lid
    for clave in ambiguos:
        mapa.pop(clave, None)
    return mapa, ambiguos


def leer_filas_excel_fallidos(ruta):
    """Extrae id_interno/Cadete/Logistica Inversa de 1 Excel de Lightdata
    -- mismo parser de filas crudas que `reconciliar_estado_fecha_estado.py`
    (header "ID (Interno)" dentro de las primeras 10 filas)."""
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

    filas_por_id = {}
    for r in range(fila_encabezado + 1, len(filas_crudas)):
        valores = filas_crudas[r]
        id_interno = normalizar_id(valores[idx["ID (Interno)"]] if idx.get("ID (Interno)") is not None else None)
        if not id_interno:
            continue
        filas_por_id[id_interno] = {
            "cadete": texto_o_none(valores[idx["Cadete"]]) if "Cadete" in idx else None,
            "logistica_inversa": texto_o_none(valores[idx["Logistica Inversa"]]) if "Logistica Inversa" in idx else None,
            "estado": texto_o_none(valores[idx["Estado"]]) if "Estado" in idx else None,
            "fecha_estado": parsear_fecha(valores[idx["Fecha estado"]]) if "Fecha estado" in idx else None,
        }
    return filas_por_id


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
    print(f"{len(candidatos)} envíos candidatos (estado en parametros_fallidos_mapeo,"
          f" logistica_inversa_real=true, Estancado en planta con chofer asignado,"
          f" o con caso pendiente en fallidos_seguimiento).")

    sin_entregar = obtener_sin_entregar()
    print(f"{len(sin_entregar)} envíos sin entregar fuera de la ventana en vivo, para refrescar estado.")
    mapa_canonico = construir_mapa_canonico()

    if not candidatos and not sin_entregar:
        print("Nada para actualizar.")
        return

    fechas = [info["fecha_mercadopacks"][:10] for info in [*candidatos.values(), *sin_entregar.values()] if info.get("fecha_mercadopacks")]
    hoy = _fecha_art_hoy()
    fecha_desde = min(datetime.strptime(f, "%Y-%m-%d").date() for f in fechas) if fechas else hoy - timedelta(days=RANGO_DIAS_MAXIMO_RESPALDO)
    dias_totales = (hoy - fecha_desde).days + 1
    print(f"Pidiendo Excel(s) de Lightdata, rango {fecha_desde.strftime('%d/%m/%Y')} a {hoy.strftime('%d/%m/%Y')}"
          f" ({dias_totales} días, en tandas de {RANGO_DIAS_POR_TANDA})...")

    filas_por_id = {}
    inicio = time.monotonic()
    tanda_desde = fecha_desde
    while tanda_desde <= hoy:
        tanda_hasta = min(tanda_desde + timedelta(days=RANGO_DIAS_POR_TANDA - 1), hoy)
        print(f"  Tanda {tanda_desde.strftime('%d/%m/%Y')} a {tanda_hasta.strftime('%d/%m/%Y')}...")
        ruta = con_reintentos(lambda: descargar_rango(usuario, clave, tanda_desde, tanda_hasta))
        filas_por_id.update(leer_filas_excel_fallidos(ruta))
        tanda_desde = tanda_hasta + timedelta(days=1)
    print(f"Excel(s) descargados y leídos en {time.monotonic() - inicio:.1f}s. {len(filas_por_id)} filas con ID (Interno).")

    cambios_estado = calcular_cambios_estado(sin_entregar, filas_por_id, mapa_canonico)
    print(f"{len(cambios_estado)} envíos con estado/fecha_estado desactualizado.")

    mapa_nombres, ambiguos = construir_mapa_nombre_a_lightdata_id(sb)
    if ambiguos:
        print(f"  {len(ambiguos)} nombre/s de repartidor ambiguo/s (homónimos) -- esos casos no tocan el chofer ya guardado.")

    actualizaciones = []
    no_encontrados = []
    sin_match_chofer = []
    for id_interno, info in candidatos.items():
        fila = filas_por_id.get(id_interno)
        if fila is None:
            no_encontrados.append(info["tracking"])
            continue
        actualizacion = {
            "id_interno": id_interno,
            "logistica_inversa_real": _tiene_logistica_inversa_real(fila.get("logistica_inversa")),
            "estado_ml": None,  # no viene en el Excel -- el RPC lo conserva (coalesce)
            "did_cliente": None,
        }
        cadete = fila.get("cadete")
        if not cadete:
            # Bug real 2026-12-21: al desasignarse en Lightdata esta
            # columna viene vacía -- 0 es el sentinel que el RPC traduce a
            # NULL (nunca mandar None acá, eso significa "no tocar").
            actualizacion["chofer_lightdata_id"] = 0
        else:
            lid = mapa_nombres.get(_normalizar_para_match(cadete))
            if lid is not None:
                actualizacion["chofer_lightdata_id"] = lid
            else:
                actualizacion["chofer_lightdata_id"] = None  # ambiguo o sin match -- no tocar
                sin_match_chofer.append((info["tracking"], cadete))
        actualizaciones.append(actualizacion)

    print(f"{len(actualizaciones)} actualizaciones, {len(no_encontrados)} no encontrados en el Excel"
          f" (de baja/eliminados, probablemente), {len(sin_match_chofer)} con nombre de repartidor sin match.")
    if no_encontrados:
        print("  No encontrados:", ", ".join(no_encontrados[:20]))
    if sin_match_chofer:
        print("  Sin match de repartidor:", ", ".join(f"{t} ({c})" for t, c in sin_match_chofer[:20]))

    if dry_run:
        print("(--dry-run: no se escribió nada en Supabase)")
        for a in actualizaciones[:20]:
            print(" ", a)
        for c in cambios_estado[:20]:
            print(" ", c)
        return

    for i in range(0, len(cambios_estado), LOTE_RPC):
        sb.rpc("actualizar_estado_fecha_estado_lote", {"filas": cambios_estado[i:i + LOTE_RPC]}).execute()
        print(f"  estados actualizados {min(i + LOTE_RPC, len(cambios_estado))}/{len(cambios_estado)}")

    for i in range(0, len(actualizaciones), LOTE_RPC):
        lote = actualizaciones[i:i + LOTE_RPC]
        sb.rpc("actualizar_envio_lightdata_vivo_lote", {"filas": lote}).execute()
        print(f"  actualizados {min(i + LOTE_RPC, len(actualizaciones))}/{len(actualizaciones)}")

    print("Listo.")


if __name__ == "__main__":
    main()
