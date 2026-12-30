"""
importar_datos_pago_repartidores.py
------------------------------------
Importa CUIT/CBU/Alias por repartidor desde el mismo CSV de "Data_Precios"
ya usado por importar_precios_repartidores.py (columnas CUIT, CBU, ALIAS) a
choferes_roster.cuit / alias_pago / cbu -- una sola vez, para no arrancar
Conciliación de Pagos (2026-12-31_conciliacion_pagos_repartidores.sql) con
estos datos vacíos.

El repartidor se matchea por nombre normalizado (mayúsculas, sin acentos,
espacios colapsados) contra choferes_roster.nombre -- igual criterio que
importar_precios_repartidores.py. Sin match o ambiguos (más de un chofer
con el mismo nombre normalizado): se listan al final, no se adivina.

Filas sin ningún dato (CUIT, CBU y ALIAS los 3 vacíos) se saltean.

Uso:
    python importar_datos_pago_repartidores.py data_precios_combinado.csv --dry-run
    python importar_datos_pago_repartidores.py data_precios_combinado.csv
"""

import argparse
import csv
import os
import re
import sys
import unicodedata

from dotenv import load_dotenv

load_dotenv()


def norm(s):
    if s is None:
        return ""
    s = unicodedata.normalize("NFD", str(s).strip())
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    s = re.sub(r"\s+", " ", s)
    return s.upper()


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
            cuit = (row.get("CUIT") or "").strip()
            cbu = (row.get("CBU") or "").strip()
            alias = (row.get("ALIAS") or "").strip()
            if not (cuit or cbu or alias):
                continue
            filas.append({"nombre": nombre, "nombre_norm": norm(nombre), "cuit": cuit, "cbu": cbu, "alias": alias})

    print(f"Filas con algún dato de pago en el CSV: {len(filas)}")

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

    # Bulk real (1 solo UPDATE con VALUES, no uno por repartidor -- regla
    # obligatoria del proyecto de scripts de importación masiva).
    filas_update = [
        (chofer_id, fila["cuit"] or None, fila["cbu"] or None, fila["alias"] or None)
        for chofer_id, fila in a_importar
    ]
    execute_values(
        cur,
        """
        update public.choferes_roster as cr set
          cuit = data.cuit,
          cbu = data.cbu,
          alias_pago = data.alias_pago
        from (values %s) as data (chofer_id, cuit, cbu, alias_pago)
        where cr.id = data.chofer_id
        """,
        filas_update,
    )
    conn.commit()
    conn.close()
    print(f"\nListo. {len(filas_update)} repartidores actualizados con CUIT/CBU/Alias.")


if __name__ == "__main__":
    main()
