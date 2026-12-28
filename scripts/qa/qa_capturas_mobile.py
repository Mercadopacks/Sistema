"""
qa_capturas_mobile.py
----------------------
Herramienta de QA visual (RWD, 2026-12-15): saca capturas REALES del
dashboard en un viewport de celular, con la red de Supabase mockeada
(mismo patrón que qa_percepcion_carga_inicial.py -- no necesita
credenciales ni datos reales, cualquier llamada no mockeada explícitamente
devuelve `[]`, así que las pantallas cargan en su estado "vacío" pero
sin romperse).

No valida nada automáticamente -- el objetivo es darle a Claude capturas
reales para poder revisar maquetación/responsive sin depender de que el
usuario mande una captura por cada ronda.

Uso:
    python qa_capturas_mobile.py [--ancho 390] [--alto 844] [--salida DIR]

Guarda un .png por pantalla en --salida (por defecto, una carpeta
"capturas_mobile" al lado de este script).

Necesita: playwright (`pip install playwright` + `playwright install
chromium`, una sola vez).
"""

import argparse
import asyncio
import json
import os
import socket
import subprocess
import sys
import time

from playwright.async_api import async_playwright

RAIZ_REPO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")

FAKE_USER = {
    "id": "11111111-1111-1111-1111-111111111111",
    "aud": "authenticated", "role": "authenticated",
    "email": "qa-capturas-mobile@test.com",
    "app_metadata": {}, "user_metadata": {},
    "created_at": "2026-01-01T00:00:00Z",
}

PERFIL_ADMIN = [{
    "id": "perfil-qa-1", "auth_user_id": FAKE_USER["id"],
    "nombre": "QA", "apellido": "Capturas Mobile", "es_admin": True,
    "tipo_usuario": "administrativo", "activo": True,
    "vistas_permitidas": [], "clientes_lightdata_ids": [],
}]

RESUMEN_ENVIOS_VACIO = {
    "resumen": {"total": 0, "a_retirar": 0, "total_flex": 0, "a_retirar_flex": 0},
    "por_estado_hora": {}, "por_estado_hora_flex": {}, "por_hora": {},
    "por_zona": [], "por_chofer": [],
}

# Cada pantalla: (nombre_archivo, [selectores a clickear en orden antes de
# capturar]). El primer click siempre es el toggle del sidebar en mobile
# (ver #sidebar-toggle-mobile en index.html); si la vista vive dentro de
# un nav-group colapsado, hay que abrir el grupo (click en su label) antes
# de clickear el sub-ítem.
PANTALLAS = [
    ("dashboard-envios", ["[data-vista='envios']"]),
    ("envios-listado", ["[data-vista='envios-listado']"]),
    ("fallidos", ['.nav-group-label[data-grupo="fallidos-cambios"]', "[data-vista='fallidos']"]),
    ("seguimiento-ruta", ['.nav-group-label[data-grupo="repartidores"]', "[data-vista='repa-ruta']"]),
    ("asistencia", ['.nav-group-label[data-grupo="repartidores"]', "[data-vista='repa-asistencia']"]),
    ("liquidacion-clientes", ['.nav-group-label[data-grupo="liquidacion-clientes"]', "[data-vista='liquidacion-clientes']"]),
    ("liquidacion-repartidores", ['.nav-group-label[data-grupo="liquidacion-repartidores"]', "[data-vista='liquidacion-repartidores']"]),
]


def _token_body():
    return {
        "access_token": "fake.access.token", "token_type": "bearer",
        "expires_in": 3600, "expires_at": int(time.time()) + 3600,
        "refresh_token": "fake-refresh-token", "user": FAKE_USER,
    }


def _puerto_libre(host, puerto):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex((host, puerto)) != 0


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ancho", type=int, default=390)
    ap.add_argument("--alto", type=int, default=844)
    ap.add_argument("--salida", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "capturas_mobile"))
    args = ap.parse_args()
    os.makedirs(args.salida, exist_ok=True)

    puerto = 8765
    proceso_server = None
    if _puerto_libre("127.0.0.1", puerto):
        puerto = 8766
        proceso_server = subprocess.Popen(
            [sys.executable, "-m", "http.server", str(puerto)],
            cwd=RAIZ_REPO, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        time.sleep(0.6)

    try:
        async with async_playwright() as p:
            b = await p.chromium.launch()
            pg = await b.new_page(viewport={"width": args.ancho, "height": args.alto})

            errores_js = []
            pg.on("pageerror", lambda e: errores_js.append(str(e)))

            async def handle_rest(route):
                url = route.request.url
                if "perfiles_usuario" in url:
                    await route.fulfill(status=200, content_type="application/json", body=json.dumps(PERFIL_ADMIN))
                elif "resumen_envios" in url:
                    await route.fulfill(status=200, content_type="application/json", body=json.dumps(RESUMEN_ENVIOS_VACIO))
                else:
                    await route.fulfill(status=200, content_type="application/json", body="[]")

            async def handle_auth(route):
                url = route.request.url
                if "/auth/v1/token" in url:
                    await route.fulfill(status=200, content_type="application/json", body=json.dumps(_token_body()))
                elif "/auth/v1/user" in url:
                    await route.fulfill(status=200, content_type="application/json", body=json.dumps(FAKE_USER))
                else:
                    await route.continue_()

            await pg.route("**/rest/v1/**", handle_rest)
            await pg.route("**/rpc/**", handle_rest)
            await pg.route("**/auth/v1/**", handle_auth)

            await pg.goto(f"http://localhost:{puerto}/index.html", wait_until="networkidle")
            await pg.fill("#login-email", "qa-capturas-mobile@test.com")
            await pg.fill("#login-password", "lo-que-sea")
            await pg.click("#login-form button[type=submit], #login-form button")
            await pg.wait_for_timeout(1800)

            es_mobile = args.ancho <= 768
            for nombre, selectores in PANTALLAS:
                if es_mobile:
                    await pg.click("#sidebar-toggle-mobile")
                    await pg.wait_for_timeout(200)
                for sel in selectores:
                    if sel.startswith(".nav-group-label"):
                        # Es un toggle -- si el grupo ya quedó abierto por
                        # una pantalla anterior de la misma corrida, NO
                        # clickear de nuevo (lo cerraría en vez de dejarlo
                        # abierto).
                        ya_abierto = await pg.eval_on_selector(
                            sel, "el => el.closest('.nav-group').classList.contains('abierto')"
                        )
                        if ya_abierto:
                            continue
                    await pg.click(sel)
                    await pg.wait_for_timeout(250)
                await pg.wait_for_timeout(600)
                ruta = os.path.join(args.salida, f"{nombre}.png")
                await pg.screenshot(path=ruta, full_page=True)
                print(f"Guardado: {ruta}")

            await b.close()

        if errores_js:
            print("\nErrores de JS detectados durante la navegación:")
            for e in errores_js:
                print(" -", e)
    finally:
        if proceso_server:
            proceso_server.terminate()


if __name__ == "__main__":
    asyncio.run(main())
