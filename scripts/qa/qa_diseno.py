"""Control de diseño: falla si vuelve a aparecer un color, un estilo o un
mensaje de estado escrito a mano. Uso: python scripts/qa/qa_diseno.py"""
import re
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
COLOR = re.compile(r"(?<![\w&])(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})(?![\w-])(?=\s*[;\"')}])|rgba?\(\s*\d")
# No cargan los estilos del sistema (hojas de impresión y PDF).
SIN_ESTILOS = {"asistencia.js", "liquidacion-vista.js", "reporte-pendientes-pdf.js"}


def sin_comentarios(texto):
    texto = re.sub(r"<!--.*?-->|/\*.*?\*/", lambda m: "\n" * m.group().count("\n"), texto, flags=re.S)
    return re.sub(r"(?m)^\s*//.*$", "", texto)


def revisar():
    fallas = []
    archivos = [RAIZ / "index.html", *RAIZ.glob("css/*.css"), *RAIZ.glob("js/**/*.js")]
    for ruta in archivos:
        if ruta.name == "tokens.css":
            continue
        for n, linea in enumerate(sin_comentarios(ruta.read_text(encoding="utf-8")).splitlines(), 1):
            donde = f"{ruta.relative_to(RAIZ).as_posix()}:{n}"
            # Los mapas y la consola necesitan el color literal.
            literal_ok = ruta.name in SIN_ESTILOS or any(x in linea for x in ("circleMarker", "weight:", "console.", "%c", "COLOR_"))
            if not literal_ok and COLOR.search(linea):
                fallas.append(f"{donde}  color escrito a mano (usar una variable de css/tokens.css)")
            if ruta.suffix == ".css" and re.search(r"(font-size|border-radius)\s*:\s*[^;}]*[1-9][\d.]*px", linea):
                fallas.append(f"{donde}  letra o borde fuera de la escala (usar --letra-* / --radio-*)")
            # Solo se permite style="" cuando lleva un valor calculado.
            for estilo in re.findall(r'\sstyle="([^"]*)"', linea):
                if "${" not in estilo and ruta.name not in SIN_ESTILOS:
                    fallas.append(f"{donde}  style fijo (crear una clase)")
            if ruta.suffix == ".js" and ruta.name != "estados.js" and re.search(r"<(p|tr><td)[^>]*class=\"sin-datos", linea):
                fallas.append(f"{donde}  mensaje de estado a mano (usar js/ui/estados.js)")
    return fallas


if __name__ == "__main__":
    fallas = revisar()
    print("\n".join(fallas) if fallas else "Diseño: sin valores escritos a mano.")
    sys.exit(1 if fallas else 0)
