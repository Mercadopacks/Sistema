"""
qa_security_definer_mis_liquidaciones.py
------------------------------------------
Test de regresión para la clase de bug de 2026-11-26 Y 2026-11-28 (dos
veces la misma clase de bug, ver reglas_de_negocio.md): una RPC que usa
"Mis Liquidaciones" (pantalla de cliente) pierde `security definer` al
ser reescrita con un `create or replace function` que no copia ese
atributo -- un CREATE OR REPLACE pisa TODOS los atributos de la función,
no solo el cuerpo, así que cada reescritura corre el riesgo de volver a
quitarlo en silencio.

Síntoma cuando pasa: el cliente ve cantidades/filas bien (porque `envios`
sí lo deja ver sus propios datos por RLS) pero precios/montos en null o
$0 en TODO (porque `precios_cliente`/`precios_cliente_envio` tienen RLS
restringida a admin, y sin security definer la función corre con los
permisos de quien la invoca, no con los del dueño de la función).

Qué chequea (contra la base real, vía SUPABASE_DB_URL -- solo lectura de
catálogo, pg_proc/pg_get_functiondef, no toca datos de negocio):
  1. Cada RPC de la lista FUNCIONES_CLIENTE tiene `security definer`
     (`pg_proc.prosecdef = true`).
  2. Cada una tiene `search_path` fijado (`proconfig` contiene
     `search_path=...`) -- buena práctica obligatoria junto con security
     definer (si no, es vulnerable a que alguien con permiso de crear
     funciones/schemas haga un search-path hijacking).
  3. Cada una llama a `puede_ver_envio_de_cliente(` en su cuerpo (el
     guard de autorización -- sin esto, security definer por sí solo
     sería peor: dejaría a CUALQUIER cliente autenticado ver la
     liquidación de CUALQUIER OTRO cliente, no solo la suya).

Si agregás una RPC nueva a js/pantallas/mis-liquidaciones.js, agregala
también a FUNCIONES_CLIENTE acá.

Uso:
    python qa_security_definer_mis_liquidaciones.py

Necesita: SUPABASE_DB_URL (entorno o scripts/.env). Es de solo lectura
de catálogo -- seguro de correr en cualquier momento, incluido en CI
después de cualquier migración que toque estas funciones.
"""

import os
import sys

from dotenv import load_dotenv

load_dotenv()

# Toda RPC que llame directamente js/pantallas/mis-liquidaciones.js (o
# cualquier otra pantalla de cliente futura) sobre tablas con RLS
# restringida a admin tiene que estar acá.
FUNCIONES_CLIENTE = [
    "resumen_matriz_liquidacion_cliente",
    "detalle_liquidacion_cliente",
    "tipo_servicio_cliente",
]

# Estas consultan solo tablas con RLS abierta al propio cliente (o
# ninguna tabla restringida) -- no necesitan el guard de
# puede_ver_envio_de_cliente, pero sí deberían seguir siendo security
# definer si alguna vez empiezan a tocar una tabla restringida.
SIN_GUARD_OBLIGATORIO = {"tipo_servicio_cliente"}


def main():
    import psycopg2

    url = os.environ.get("SUPABASE_DB_URL")
    if not url:
        sys.exit("Falta SUPABASE_DB_URL en el entorno (o scripts/.env).")

    conn = psycopg2.connect(url, connect_timeout=10)
    errores = []
    try:
        with conn.cursor() as cur:
            for nombre in FUNCIONES_CLIENTE:
                cur.execute(
                    "select prosecdef, proconfig, pg_get_functiondef(oid) "
                    "from pg_proc where proname = %s",
                    (nombre,),
                )
                filas = cur.fetchall()
                if not filas:
                    errores.append(f"{nombre}: no existe ninguna función con ese nombre.")
                    continue
                if len(filas) > 1:
                    errores.append(f"{nombre}: hay {len(filas)} overloads -- revisar a mano cuál es la real.")
                for prosecdef, proconfig, definicion in filas:
                    if not prosecdef:
                        errores.append(
                            f"{nombre}: NO es security definer -- un cliente que la invoque "
                            f"va a correr la consulta con sus propios permisos, y cualquier join "
                            f"contra una tabla con RLS de admin le va a devolver 0 filas en silencio."
                        )
                    if not proconfig or not any(c.startswith("search_path=") for c in proconfig):
                        errores.append(f"{nombre}: no tiene search_path fijado (set search_path = public, pg_temp).")
                    if nombre not in SIN_GUARD_OBLIGATORIO and "puede_ver_envio_de_cliente(" not in definicion:
                        errores.append(
                            f"{nombre}: es security definer pero no llama a "
                            f"puede_ver_envio_de_cliente() -- sin ese guard, cualquier cliente "
                            f"autenticado podría pedir la liquidación de OTRO cliente con solo "
                            f"cambiar el p_did_cliente."
                        )
    finally:
        conn.close()

    if errores:
        print(f"FALLÓ -- {len(errores)} problema(s) de seguridad en RPCs de Mis Liquidaciones:")
        for e in errores:
            print(f"  - {e}")
        sys.exit(1)

    print(f"OK -- las {len(FUNCIONES_CLIENTE)} funciones de Mis Liquidaciones tienen "
          f"security definer + search_path + guard de autorización.")


if __name__ == "__main__":
    main()
