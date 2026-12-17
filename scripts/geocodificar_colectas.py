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
import sys
import time

from dotenv import load_dotenv

load_dotenv()

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "MercadopacksSistema/1.0 (uso interno)"

# Todas las direcciones conocidas de este módulo son de CABA/GBA/La
# Plata/Pilar/Luján -- se exige que el candidato caiga en esta caja (más
# `countrycodes=ar` en la consulta) en vez de aceptar el primer resultado
# de Nominatim sin más: calles homónimas en otra ciudad/provincia dieron
# resultados reales equivocados ("UGARTE 2270" -> Lima, Perú; "AV. 1 DE
# MAYO 5957 / SAN MARTIN" -> Rosario una corrida, Jujuy la otra).
BUENOS_AIRES_BBOX = {"lat_min": -36.8, "lat_max": -33.0, "lon_min": -61.5, "lon_max": -57.0}


def _dentro(lat, lon, bbox):
    return bbox["lat_min"] <= lat <= bbox["lat_max"] and bbox["lon_min"] <= lon <= bbox["lon_max"]


def geocodificar(direccion, localidad):
    import requests

    consulta = direccion if not localidad else f"{direccion}, {localidad}"
    params = {
        "q": f"{consulta}, Argentina",
        "format": "json",
        "limit": 5,
        "countrycodes": "ar",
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
        if _dentro(lat, lon, BUENOS_AIRES_BBOX):
            return lat, lon
    return None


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
        cur.execute(f"select id, direccion, localidad from public.clientes_colectas {condicion} order by id")
        filas = cur.fetchall()
        print(f"Direcciones a geocodificar: {len(filas)}")
        if not filas:
            return

        sin_resultado = []
        geocodificadas = 0
        for i, (id_, direccion, localidad) in enumerate(filas):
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
                print(f"  [{id_}] {direccion} -> {lat}, {lon}")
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
