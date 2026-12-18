"""
geocodificar_colectas.py
------------------------------------
Geocodifica las direcciones de `clientes_colectas` que todavía no tienen
latitud/longitud (pedido 2026-12-10/16: mapa de pines en Colectas ·
Seguimiento), usando Nominatim (OpenStreetMap) -- sin API key, sin tarjeta,
pero con uso respetuoso obligatorio: 1 request/segundo y un User-Agent que
identifique el proyecto (si no, Nominatim banea la IP).

No inventa nada si Nominatim no encuentra la dirección: esas filas quedan
sin lat/lng (se listan al final) y simplemente no muestran pin en el mapa
hasta cargarse a mano.

Uso:
    python geocodificar_colectas.py [--dry-run] [--forzar-todas]

    --dry-run       no escribe nada, solo muestra qué geocodificaría.
    --forzar-todas  re-geocodifica también las que ya tienen lat/lng
                    (por si se corrigió una dirección a mano en la base).
"""

import argparse
import re
import sys
import time

from dotenv import load_dotenv

load_dotenv()

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "MercadopacksSistema/1.0 (uso interno)"

# Pedido 2026-12-18: muchas direcciones reales traen piso/depto/oficina/
# observaciones mezclados con la calle ("Av. Rivadavia 1234 piso 3 dto B
# (timbre azul)") -- eso es ruido para el geocoder (busca la CALLE, no el
# departamento) y explica buena parte de las ubicaciones mal resueltas o
# sin resultado. Se limpia antes de consultar; la columna `direccion` en
# la base no se toca. Mismo patrón duplicado (a propósito, sin módulo
# compartido entre Python y JS) en `colectas-planificacion.js` y
# `colectas-seguimiento.js`.
RUIDO_GEOCODING = [
    re.compile(r"\(([^)]*)\)"),
    re.compile(r"\b(piso|p\.?)\s*[a-z0-9]+\b", re.IGNORECASE),
    re.compile(r"\b(depto|dpto|dto)\.?\s*[a-z0-9]*\b", re.IGNORECASE),
    re.compile(r"\b(oficina|of)\.?\s*[a-z0-9]*\b", re.IGNORECASE),
    re.compile(r"\blocal\s*[a-z0-9]+\b", re.IGNORECASE),
    re.compile(r"\buf\s*[a-z0-9]+\b", re.IGNORECASE),
    re.compile(r"\btimbre\s*[a-z0-9]*\b", re.IGNORECASE),
    re.compile(r"\bporter[oa]\s*[a-z0-9]*\b", re.IGNORECASE),
]


def limpiar_direccion_geocoding(direccion):
    limpia = direccion or ""
    for patron in RUIDO_GEOCODING:
        limpia = patron.sub(" ", limpia)
    limpia = re.sub(r"[,\s]+", " ", limpia).strip(" ,-")
    return limpia or direccion

# Todas las direcciones conocidas de este módulo son de CABA/GBA/La
# Plata/Pilar/Luján -- se exige que el candidato caiga en esta caja (más
# `countrycodes=ar` en la consulta) en vez de aceptar el primer resultado
# de Nominatim sin más: calles homónimas en otra ciudad/provincia dieron
# resultados reales equivocados ("UGARTE 2270" -> Lima, Perú; "AV. 1 DE
# MAYO 5957 / SAN MARTIN" -> Rosario una corrida, Jujuy la otra).
#
# Pedido 2026-12-18: la caja anterior (lat hasta -33.0) era demasiado
# generosa -- llegaba hasta Gualeguaychú, Entre Ríos (lat ~-33.0, lon
# ~-58.5), y "PEDRIEL 4259 SAN MARTIN" (sin localidad real, solo "PROV")
# cayó ahí en una corrida real. Caja ajustada al área real donde operan
# los clientes de colectas, verificada contra los ~130 puntos ya
# geocodificados (ninguno quedaba afuera salvo los 2 casos sospechosos).
BUENOS_AIRES_BBOX = {"lat_min": -35.3, "lat_max": -34.2, "lon_min": -59.3, "lon_max": -57.85}


def _dentro(lat, lon, bbox):
    return bbox["lat_min"] <= lat <= bbox["lat_max"] and bbox["lon_min"] <= lon <= bbox["lon_max"]


def _provincia_valida(address):
    # Segunda red de seguridad (pedido 2026-12-18): una caja rectangular
    # no puede excluir del todo una ciudad de OTRA provincia que caiga
    # justo adentro (como pasó con Gualeguaychú) -- se pide el detalle de
    # dirección a Nominatim y se exige que la provincia sea Buenos Aires o
    # CABA. Si Nominatim no informa provincia, se confía solo en la caja.
    if not address:
        return True
    prov = address.get("state") or ""
    return not prov or prov in ("Buenos Aires", "Ciudad Autónoma de Buenos Aires")


def geocodificar(direccion, localidad):
    import requests

    direccion_limpia = limpiar_direccion_geocoding(direccion)
    consulta = direccion_limpia if not localidad else f"{direccion_limpia}, {localidad}"
    params = {
        "q": f"{consulta}, Argentina",
        "format": "json",
        "limit": 5,
        "countrycodes": "ar",
        "addressdetails": 1,
    }
    resp = requests.get(NOMINATIM_URL, params=params, headers={"User-Agent": USER_AGENT}, timeout=15)
    resp.raise_for_status()
    resultados = resp.json()

    # Todas las direcciones conocidas de este módulo caen en CABA/GBA/La
    # Plata/Pilar/Luján -- si ningún candidato cae en esa zona, no se
    # adivina con el más cercano (bug real: "AV. 1 DE MAYO 5957 / SAN
    # MARTIN" dio un resultado DISTINTO y erróneo en cada corrida --
    # Rosario una vez, Jujuy la otra -- porque el nombre de calle es
    # ambiguo en toda Argentina; mejor dejarla sin geocodificar que
    # arriesgar un pin en la ciudad equivocada).
    for r in resultados:
        lat, lon = float(r["lat"]), float(r["lon"])
        if _dentro(lat, lon, BUENOS_AIRES_BBOX) and _provincia_valida(r.get("address")):
            return lat, lon
    return None


def _distancia_m(lat1, lon1, lat2, lon2):
    # Aproximación equirectangular -- más que suficiente para comparar
    # ubicaciones dentro del área de Buenos Aires (no hace falta Haversine
    # exacto para decidir "¿esto se movió mucho?").
    import math

    lat_media = math.radians((lat1 + lat2) / 2)
    dx = math.radians(lon2 - lon1) * math.cos(lat_media)
    dy = math.radians(lat2 - lat1)
    return math.sqrt(dx * dx + dy * dy) * 6371000


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--forzar-todas", action="store_true")
    args = parser.parse_args()

    import os

    url = os.environ.get("SUPABASE_DB_URL")
    if not url:
        sys.exit("Falta SUPABASE_DB_URL en el entorno (o scripts/.env).")

    import psycopg2

    conn = psycopg2.connect(url, connect_timeout=10)
    try:
        cur = conn.cursor()
        condicion = "" if args.forzar_todas else "where latitud is null or longitud is null"
        cur.execute(f"select id, direccion, localidad, latitud, longitud from public.clientes_colectas {condicion} order by id")
        filas = cur.fetchall()
        print(f"Direcciones a geocodificar: {len(filas)}")
        if not filas:
            return

        sin_resultado = []
        cambios_grandes = []  # (id, direccion, lat_vieja, lon_vieja, lat_nueva, lon_nueva, metros) -- pedido 2026-12-18: al re-geocodificar con --forzar-todas para revisar ubicaciones ya cargadas, un salto grande de posición es justo lo que hay que mirar a mano antes de confiar ciegamente en el resultado nuevo.
        geocodificadas = 0
        for i, (id_, direccion, localidad, lat_vieja, lon_vieja) in enumerate(filas):
            try:
                resultado = geocodificar(direccion, localidad)
            except Exception as exc:
                print(f"  [{id_}] ERROR consultando Nominatim para \"{direccion}\": {exc}")
                resultado = None

            if resultado is None:
                sin_resultado.append((id_, direccion, localidad))
                print(f"  [{id_}] SIN resultado: {direccion}" + (f", {localidad}" if localidad else ""))
            else:
                lat, lon = resultado
                aviso = ""
                if lat_vieja is not None and lon_vieja is not None:
                    metros = _distancia_m(float(lat_vieja), float(lon_vieja), lat, lon)
                    if metros > 500:
                        cambios_grandes.append((id_, direccion, float(lat_vieja), float(lon_vieja), lat, lon, metros))
                        aviso = f"  <-- se movió ~{metros/1000:.1f} km, REVISAR"
                print(f"  [{id_}] {direccion} -> {lat}, {lon}{aviso}")
                if not args.dry_run:
                    cur.execute(
                        "update public.clientes_colectas set latitud=%s, longitud=%s where id=%s",
                        (lat, lon, id_),
                    )
                geocodificadas += 1

            # Política de uso de Nominatim: máximo 1 request/segundo.
            if i < len(filas) - 1:
                time.sleep(1.1)

        if args.dry_run:
            print(f"\n(--dry-run: no se escribió nada) {geocodificadas} se habrían geocodificado, {len(sin_resultado)} sin resultado.")
        else:
            conn.commit()
            print(f"\nListo -- {geocodificadas} direcciones geocodificadas, {len(sin_resultado)} sin resultado (revisar a mano).")

        if cambios_grandes:
            print(f"\n{len(cambios_grandes)} direcciones cambiaron de posición más de 500m (revisar que la nueva ubicación sea la correcta):")
            for id_, direccion, lat_v, lon_v, lat_n, lon_n, metros in cambios_grandes:
                print(f"  id={id_}: {direccion} -- antes ({lat_v},{lon_v}) ahora ({lat_n},{lon_n}), ~{metros/1000:.1f} km")

        if sin_resultado:
            print("\nSin resultado (cargar lat/lng a mano si hace falta el pin):")
            for id_, direccion, localidad in sin_resultado:
                print(f"  id={id_}: {direccion}" + (f", {localidad}" if localidad else ""))
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    main()
