"""
qa_permisos_vista_vs_tablas.py
--------------------------------
Test de regresión para la clase de bug encontrada en la auditoría de
2026-12-06 (ver reglas_de_negocio.md, sección 4): una policy RLS gateada
por `tiene_permiso_vista('X')` se escribe pensando SOLO en el módulo que
existía cuando se creó la tabla, y cuando otro módulo nuevo pasa a leer o
escribir la misma tabla, nadie vuelve a tocar esa policy -- el usuario con
la vista "correcta" para el módulo nuevo queda bloqueado por RLS sin
ningún error visible (un `.select()`/`.update()` filtrado por RLS no tira
excepción, simplemente devuelve menos filas o 0 filas afectadas).

Encontrados y corregidos en esa auditoría (ver migraciones
2026-12-06_fix_direccion_destinatario_envios_listado.sql,
2026-12-06b_fix_fallidos_seguimiento_update_remitos.sql,
2026-12-06c_fix_precios_cliente_select_liquidacion_clientes.sql,
2026-12-06d_fix_extras_clientes_vista_propia.sql):
  - envios_contacto_destinatario (select): solo dejaba pasar 'fallidos',
    pero envios-listado.js y remitos.js también leen `direccion`.
  - fallidos_seguimiento (update): solo dejaba pasar 'fallidos', pero
    remitos.js también actualiza `estatus` al generar/anular un remito.
  - precios_cliente (select): solo dejaba pasar 'admin', pero
    liquidacion-clientes.js (vista separada a propósito) lee esta tabla.
  - liquidacion_extras_clientes (insert/update/delete): solo dejaba pasar
    'admin', pero la vista 'extras-liquidacion-clientes' existe
    específicamente para delegar este permiso sin dar 'admin' completo.

Qué chequea (contra la base real, vía SUPABASE_DB_URL -- solo lectura de
catálogo, pg_policy/pg_get_expr, no toca datos de negocio): para cada
tabla de MAPEO_TABLA_VISTAS, que el `using`/`with check` de cada policy
relevante mencione (vía `tiene_permiso_vista(...)`) AL MENOS las vistas
declaradas como obligatorias -- no exige que sean EXACTAMENTE esas (una
policy puede ser más permisiva, ej. agregar 'admin' además), pero si falta
alguna de las declaradas, es la señal de que un módulo quedó "pisado" por
la policy de otro.

CÓMO MANTENERLO AL DÍA: cuando agregues una pantalla nueva que lea o
escriba una tabla que ya tiene RLS gateado por vista, agregá esa vista a
MAPEO_TABLA_VISTAS acá ANTES de darlo por terminado -- si no, este script
no la va a cubrir y el bug puede repetirse sin que nada lo detecte.

Uso:
    python qa_permisos_vista_vs_tablas.py

Necesita: SUPABASE_DB_URL (entorno o scripts/.env).
"""

import os
import re
import sys
from pathlib import Path

import psycopg2
from dotenv import load_dotenv

load_dotenv()

# tabla -> [(comando, [vistas que OBLIGATORIAMENTE deben poder pasar la policy])]
# comando: "r" (select), "a" (insert), "w" (update), "d" (delete), "*" (cualquiera)
MAPEO_TABLA_VISTAS = {
    "envios_contacto_destinatario": [
        ("r", ["fallidos", "envios-listado", "remitos"]),
    ],
    "fallidos_seguimiento": [
        ("w", ["fallidos", "remitos"]),
        ("a", ["fallidos"]),
    ],
    "precios_cliente": [
        ("r", ["liquidacion-clientes"]),
    ],
    "precios_cliente_envio": [
        ("r", ["liquidacion-clientes"]),
    ],
    "precios_cliente_flete": [
        ("r", ["liquidacion-clientes"]),
    ],
    "liquidacion_extras_clientes": [
        ("a", ["extras-liquidacion-clientes"]),
        ("w", ["extras-liquidacion-clientes"]),
        ("d", ["extras-liquidacion-clientes"]),
    ],
    "remitos": [
        ("r", ["remitos"]),
        ("a", ["remitos"]),
    ],
    "remito_detalle": [
        ("r", ["remitos"]),
        ("a", ["remitos"]),
    ],
}


def main():
    conn = psycopg2.connect(os.environ["SUPABASE_DB_URL"])
    cur = conn.cursor()

    cur.execute(
        """
        select c.relname, p.polcmd,
               coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' ' ||
               coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') as expr
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
        """
    )
    filas_por_tabla = {}
    for tabla, cmd, expr in cur.fetchall():
        filas_por_tabla.setdefault(tabla, []).append((cmd, expr))

    errores = []
    for tabla, reglas in MAPEO_TABLA_VISTAS.items():
        policies = filas_por_tabla.get(tabla, [])
        if not policies:
            errores.append(f"{tabla}: no tiene NINGUNA policy RLS (¿tabla renombrada o RLS deshabilitado?)")
            continue
        for cmd, vistas_obligatorias in reglas:
            # una vista puede pasar por cualquier policy cuyo cmd matchee (cmd de la
            # regla, o "*") -- juntamos todos los textos relevantes
            textos = [expr for (pcmd, expr) in policies if pcmd in (cmd, "*")]
            texto_unido = " ".join(textos)
            if not textos:
                errores.append(f"{tabla} [{cmd}]: no hay ninguna policy para este comando")
                continue
            for vista in vistas_obligatorias:
                patron = rf"tiene_permiso_vista\(\s*'{re.escape(vista)}'"
                if not re.search(patron, texto_unido):
                    errores.append(
                        f"{tabla} [{cmd}]: ninguna policy deja pasar la vista '{vista}' "
                        f"(tiene_permiso_vista('{vista}') no aparece) -- revisar si algún "
                        f"módulo quedó bloqueado"
                    )

    if errores:
        print(f"FALLÓ ({len(errores)} problema/s):")
        for e in errores:
            print(f"  - {e}")
        sys.exit(1)
    else:
        print(f"OK -- {len(MAPEO_TABLA_VISTAS)} tablas, todas las vistas declaradas tienen policy.")


if __name__ == "__main__":
    main()
