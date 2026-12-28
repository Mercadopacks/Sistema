"""
importar_precios_repartidores.py
------------------------------------
Importa la matriz de precios por repartidor x Cordón x Tamaño desde un
CSV exportado de la pestaña "Data_Precios" de la planilla vieja
"1. Reporte de liquidacion repartidores" (carpeta Drive "4. Liquidacion
Repartidores") a precios_repartidor / precios_repartidor_envio -- una
sola vez, para no arrancar el motor de Liquidación Repartidores
(2026-12-27_motor_liquidacion_repartidores.sql) con todos los precios en
$0.

Columnas esperadas en el CSV (fila 1 = encabezado real, igual a la hoja):
FIORE, REPARTIDOR, TIPO DE VEHICULO, ESTADO, CUIT, CBU, ALIAS, DIRECCION,
TELEFONO, TELEFONO ALTERNO, CONTACTO DE EMERGENCIA, OBSERVACIONES,
P. CABA, P. Z1, P. Z2, P. Z3 (Pequeños),
M. CABA, M. Z1, M. Z2, M. Z3 (Medianos),
G. CABA, G. Z1, G. Z2, G. Z3 (Grandes).

El repartidor se matchea por nombre normalizado (mayúsculas, sin
acentos, espacios colapsados) contra choferes_roster.nombre -- los que
no matcheen se listan al final para revisar a mano (no se crean
repartidores nuevos acá, mismo criterio que importar_precios_clientes.py
con lightdata_clientes). Si hay más de un repartidor del roster con el
mismo nombre normalizado, se deja afuera y se lista como ambiguo (no se
adivina cuál es).

Filas con las 12 celdas en $0 (choferes "Flete"/inactivos de la planilla
vieja, ver Data_Precios filas 183/191/929/933/936/937) se saltean --no
tiene sentido crear una matriz de precios toda en cero.

Uso:
    python importar_precios_repartidores.py data_precios_combinado.csv --dry-run
    python importar_precios_repartidores.py data_precios_combinado.csv
"""

import argparse
import csv
import os
import re
import sys
import unicodedata

from dotenv import load_dotenv

load_dotenv()

# cordon_id de parametros_cordones (ver migración 2026-11-23_mapeo_localidad_cordon.sql)
COLUMNA_CORDON = {"CABA": 1, "Z1": 2, "Z2": 3, "Z3": 4}
# tamano_paquete_id de parametros_tamanos_paquete
PREFIJO_TAMANO = {"P": 1, "M": 2, "G": 3}


def norm(s):
    if s is None:
        return ""
    s = unicodedata.normalize("NFD", str(s).strip())
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    s = re.sub(r"\s+", " ", s)
    return s.upper()


def parsear_monto(valor):
    if valor is None:
        return 0.0
    s = str(valor).strip().replace("$", "").replace(".", "").replace(",", ".")
    if not s:
        return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("archivo_csv")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    filas = []
    with open(args.archivo_csv, encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            nombre = (row.get("REPARTIDOR") or "").strip()
            if not nombre:
                continue
            precios = {}
            for col_sheet, cordon_id in COLUMNA_CORDON.items():
                for prefijo, tamano_id in PREFIJO_TAMANO.items():
                    header = f"{prefijo}. {col_sheet}"
                    precios[(tamano_id, cordon_id)] = parsear_monto(row.get(header))
            if all(v == 0 for v in precios.values()):
                continue
            filas.append({"nombre": nombre, "nombre_norm": norm(nombre), "precios": precios})

    print(f"Filas con precio real en el CSV: {len(filas)}")

    url = os.environ.get("SUPABASE_DB_URL")
    if not url:
        sys.exit("Falta SUPABASE_DB_URL en el entorno (o scripts/.env).")

    import psycopg2
    from psycopg2.extras import execute_values

    conn = psycopg2.connect(url)
    cur = conn.cursor()

    cur.execute("select id, nombre from choferes_roster")
    roster = cur.fetchall()
    roster_por_norm = {}
    for rid, rnombre in roster:
        roster_por_norm.setdefault(norm(rnombre), []).append(rid)

    sin_match = []
    ambiguos = []
    a_importar = []
    for fila in filas:
        candidatos = roster_por_norm.get(fila["nombre_norm"], [])
        if len(candidatos) == 0:
            sin_match.append(fila["nombre"])
        elif len(candidatos) > 1:
            ambiguos.append(fila["nombre"])
        else:
            a_importar.append((candidatos[0], fila))

    print(f"Matchean 1 a 1 contra choferes_roster: {len(a_importar)}")
    if sin_match:
        print(f"\nSin match en el roster ({len(sin_match)}), no se importan:")
        for n in sin_match:
            print(f"  - {n}")
    if ambiguos:
        print(f"\nAmbiguos (más de un chofer con el mismo nombre normalizado) ({len(ambiguos)}), no se importan:")
        for n in ambiguos:
            print(f"  - {n}")

    if args.dry_run:
        print("\n(--dry-run: no se escribió nada en la base)")
        conn.close()
        return

    # Bulk real (2 inserts en total, no uno por repartidor): la versión
    # anterior hacía ~8500 ida-y-vueltas de a 1 (una por celda de precio) y
    # el pooler de Supabase cortaba la conexión sola cada pocos minutos.
    # Salteamos los que ya tienen una matriz activa (reintentos previos ya
    # cargaron 364) y mandamos el resto en 2 execute_values.
    cur.execute("select chofer_id from public.precios_repartidor where activo")
    ya_importados = {r[0] for r in cur.fetchall()}
    pendientes = [(chofer_id, fila) for chofer_id, fila in a_importar if chofer_id not in ya_importados]
    print(f"Ya importados (corridas anteriores): {len(ya_importados & {c for c, _ in a_importar})}")
    print(f"Pendientes de importar: {len(pendientes)}")

    if pendientes:
        filas_precios = [(chofer_id, True) for chofer_id, _ in pendientes]
        ids_generados = execute_values(
            cur,
            "insert into public.precios_repartidor (chofer_id, activo) values %s returning id, chofer_id",
            filas_precios,
            fetch=True,
        )
        precios_id_por_chofer = {chofer_id: precios_id for precios_id, chofer_id in ids_generados}

        filas_envio = [
            (precios_id_por_chofer[chofer_id], tamano_id, cordon_id, precio)
            for chofer_id, fila in pendientes
            for (tamano_id, cordon_id), precio in fila["precios"].items()
        ]
        execute_values(
            cur,
            "insert into public.precios_repartidor_envio (precios_repartidor_id, tamano_paquete_id, cordon_id, precio) values %s",
            filas_envio,
        )
        conn.commit()

    conn.close()
    print(f"\nListo. {len(pendientes)} repartidores con matriz de precios importada en este batch.")


if __name__ == "__main__":
    main()
