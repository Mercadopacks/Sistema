"""
Sube el export crudo de LightData "tal cual" a Supabase (tabla `envios`)
para Mercadopacks Sistema — ver reglas_de_negocio.md de este repo.
Automatizado desde 2026-11-16 vía .github/workflows/publicar_supabase.yml
(cron-job.org, cada 10 min en horario operativo).

Este repo es independiente del de producción (Firestore, repo
mercadopacks-metricas-diarias) — `descargar_lightdata.py`/
`fecha_descarga.py`/`generar_reporte.py` son copias deliberadas de ese
repo, no un submódulo ni un paquete compartido (ver reglas_de_negocio.md,
"Separación de repos", para la razón y la advertencia de que hay que
mantenerlas sincronizadas a mano si LightData cambia el formato del
export). Corre contra un proyecto de Supabase separado del de producción,
usando las credenciales en `scripts/.env` en corridas locales, o los
secrets de GitHub Actions en el workflow.

Uso: python publicar_supabase.py <archivo_crudo.xls>
"""
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv
from supabase import create_client

# Etapa 2 (2026-12-08, plan Fase 0.2): columnas OPERATIVAS que este
# archivo nunca debe pisar con un snapshot viejo cuando se está
# reprocesando un día pasado (ver guardia en main()) -- son las únicas 2
# que este script escribe y que los otros 3 procesos (vincular_choferes_
# envios.py, los 2 backfill) mantienen vivas después del alta inicial.
COLUMNAS_OPERATIVAS = ("estado", "fecha_estado")

sys.path.insert(0, str(Path(__file__).parent))
from generar_reporte import cargar_export  # noqa: E402  (reusa la lectura ya resuelta del .xls)

LOTE = 500


def normalizar_id(valor) -> str | None:
    """'1034944.0' (float de pandas) -> '1034944'. Nunca se asume que viene
    como string limpio: Excel/pandas puede leer una columna numérica como
    float aunque LightData la muestre sin decimales."""
    if valor is None or (isinstance(valor, float) and pd.isna(valor)):
        return None
    try:
        return str(int(float(valor)))
    except (TypeError, ValueError):
        texto = str(valor).strip()
        return texto or None


def texto_o_none(valor) -> str | None:
    if valor is None or (isinstance(valor, float) and pd.isna(valor)):
        return None
    texto = str(valor).strip()
    return texto or None


def parsear_fecha(valor) -> str | None:
    """Acepta 'dd/mm/yyyy HH:MM' o 'dd/mm/yyyy' (formato real de LightData,
    ver diccionario_de_datos.md) y devuelve ISO 8601 con offset -03:00.

    LightData entrega estas fechas en hora de Argentina (ART = UTC-3 fijo,
    sin horario de verano, mismo criterio que el resto del proyecto — ver
    reglas_de_negocio.md) pero SIN indicarlo: el valor crudo es un
    datetime "naive". Si se manda tal cual a una columna timestamptz,
    Postgres lo toma como UTC y el resultado queda 3 horas adelantado
    (bug real detectado 2026-11-15 antes de usar estas columnas para el
    corte de las 21hs) — por eso acá se agrega el offset explícito.
    """
    if valor is None or (isinstance(valor, float) and pd.isna(valor)):
        return None
    if isinstance(valor, str) and not valor.strip():
        return None
    dt = pd.to_datetime(valor, dayfirst=True, errors="coerce")
    if pd.isna(dt):
        return None
    return dt.isoformat() + "-03:00"


def numero_o_none(valor) -> float | None:
    if valor is None or (isinstance(valor, float) and pd.isna(valor)):
        return None
    try:
        return float(valor)
    except (TypeError, ValueError):
        return None


def construir_filas(df: pd.DataFrame) -> list[dict]:
    """
    Fila de `envios` — ya NO incluye `raw` (auditoría 2026-11-19, ver
    reglas_de_negocio.md): todo lo que traía el Excel ahora es una columna
    propia, promovida acá mismo, salvo los 5 campos sensibles del
    destinatario (Nombre/Dirección/Tel./Email/Latitud/Longitud), que van
    aparte en `envios_contacto_destinatario` (construir_filas_contacto) —
    RLS por fila no alcanza para esconder columnas dentro de la MISMA
    tabla, por eso la separación real es en otra tabla.
    """
    filas = []
    for _, fila in df.iterrows():
        id_interno = normalizar_id(fila.get("ID (Interno)"))
        if not id_interno:
            continue  # misma regla que cargar_export: sin ID (Interno) no es un envío real

        fecha_mp_iso = parsear_fecha(fila.get("Fecha MercadoPacks"))
        filas.append({
            "id_interno": id_interno,
            "tracking": texto_o_none(fila.get("Número Tracking")),
            "cliente": texto_o_none(fila.get("Nombre Fantasia")),
            "localidad": texto_o_none(fila.get("Localidad")),
            "zona": texto_o_none(fila.get("Zona")),
            "estado": texto_o_none(fila.get("Estado")),
            # Promovidas desde el raw (ver diccionario_de_datos.md: ninguna de
            # las dos viene estandarizada) para que el módulo de
            # Fallidos/Cambios pueda filtrarlas sin tener que parsear jsonb en
            # cada consulta — el Estado de Lightdata no define un Cambio
            # (describe el paquete NUEVO entregado, no si el chofer ya trajo
            # el original), así que la señal real es Logistica Inversa /
            # Observaciones.
            "logistica_inversa": texto_o_none(fila.get("Logistica Inversa")),
            "observaciones": texto_o_none(fila.get("Observaciones")),
            "cadete": texto_o_none(fila.get("Cadete")),
            # Pedido 2026-11-23: antes se truncaba a solo fecha ([:10]) aunque
            # Lightdata manda hora real — la columna pasó de `date` a
            # `timestamptz` (ver migración
            # 2026-11-23_fecha_mercadopacks_con_hora.sql) para no perderla.
            "fecha_mercadopacks": fecha_mp_iso,
            "fecha_estado": parsear_fecha(fila.get("Fecha estado")),
            "fecha_asignacion": parsear_fecha(fila.get("Fecha de asignación")),
            "fecha_a_planta": parsear_fecha(fila.get("Fecha a planta")),
            "cp": texto_o_none(fila.get("CP")),
            "origen": texto_o_none(fila.get("Origen")),
            "precio": numero_o_none(fila.get("Precio")),
            "provincia": texto_o_none(fila.get("Provincia")),
            "cod_cliente": texto_o_none(fila.get("Cod.Cliente")),
            "fecha_venta": parsear_fecha(fila.get("Fecha Venta")),
            "id_venta_ml": texto_o_none(fila.get("ID venta ML")),
            "zona_precio": texto_o_none(fila.get("Zona precio")),
            "quien_estado": texto_o_none(fila.get("Quien estado")),
            "razon_social": texto_o_none(fila.get("Razon Social")),
            "url_tracking": texto_o_none(fila.get("URl Tracking")),
            "fecha_colecta": parsear_fecha(fila.get("Fecha Colecta")),
            "nombre_cuenta": texto_o_none(fila.get("Nombre cuenta")),
            "usuario_ml_id": texto_o_none(fila.get("Usuario ML ID")),
            "tipo_direccion": texto_o_none(fila.get("Tipo direccion")),
            "total_a_cobrar": numero_o_none(fila.get("Total a cobrar")),
            "metodo_envio": texto_o_none(fila.get("Método de envío")),
            "comentario_destino": texto_o_none(fila.get("Comentario Destino")),
        })
    return filas


def construir_filas_contacto(df: pd.DataFrame) -> list[dict]:
    """Datos sensibles del destinatario — ver nota en construir_filas()."""
    filas = []
    for _, fila in df.iterrows():
        id_interno = normalizar_id(fila.get("ID (Interno)"))
        if not id_interno:
            continue
        filas.append({
            "id_interno": id_interno,
            "nombre_destinatario": texto_o_none(fila.get("Nombre Destinatario")),
            "direccion": texto_o_none(fila.get("Dirección")),
            "telefono_destinatario": texto_o_none(fila.get("Tel. Destinatario")),
            "email_destinatario": texto_o_none(fila.get("Email Destinatario")),
            "latitud": numero_o_none(fila.get("Latitud")),
            "longitud": numero_o_none(fila.get("Longitud")),
        })
    return filas


def main():
    if len(sys.argv) < 2:
        sys.exit("Uso: publicar_supabase.py <archivo_crudo.xls>")

    ruta = Path(sys.argv[1])
    if not ruta.exists():
        sys.exit(f"No se encontró el archivo: {ruta}")

    # El .env real vive en scripts/.env (compartido por todas las
    # subcarpetas de scripts/, ver README.md) — este archivo se movió a
    # scripts/ingesta_lightdata/ en la reorganización 2026-11-20.
    load_dotenv(Path(__file__).parent.parent / ".env")
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        sys.exit("Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (ver scripts/.env)")

    print(f"Leyendo {ruta} ...")
    df = cargar_export(ruta)
    print(f"{len(df)} filas en el export crudo.")

    # Pedido 2026-12-13: la corrida de madrugada (ventana 21:00-01:00 ART,
    # ver cron en .github/workflows/publicar_supabase.yml) a veces trae un
    # export legítimamente VACÍO de LightData -- típicamente justo después
    # de medianoche ART, cuando FECHA_DESCARGA ya pasó al día nuevo y
    # todavía no entró ningún envío. Antes esto se trataba igual que
    # cualquier otra falla (exit code 1, corrida marcada en rojo en
    # Actions) aunque no hay nada roto: el archivo se descargó bien, solo
    # que no había datos para esa fecha/hora. Se distingue de una falla
    # real: si el export tiene 0 filas de entrada, no es un error (no hay
    # nada que subir, listo); si en cambio TIENE filas pero ninguna trae
    # un "ID (Interno)" válido, eso sí es sospechoso (cambió el formato
    # del export, o se leyó mal el archivo) y se sigue tratando como falla.
    if len(df) == 0:
        print("El export vino vacío -- no hay envíos para la fecha/hora consultada (esperable en la franja de madrugada). No es un error, no hay nada para subir.")
        return

    filas = construir_filas(df)
    print(f"{len(filas)} filas válidas (con ID (Interno)) para subir a Supabase.")
    if not filas:
        sys.exit("El export tenía filas pero ninguna con ID (Interno) válido -- revisar si cambió el formato de LightData.")

    filas_contacto = construir_filas_contacto(df)

    client = create_client(url, key)

    # Etapa 2 (2026-12-08): ¿este archivo es de HOY o de un día pasado
    # (backfill/re-disparo manual)? Se detecta del propio dato (el
    # `fecha_mercadopacks` que ya trae cada fila), no de una variable de
    # entorno que alguien podría olvidar pasar. `parsear_fecha()` ya deja
    # la fecha con el offset -03:00 explícito, así que los primeros 10
    # caracteres SON la fecha de Argentina, sin conversión adicional.
    hoy_art = (datetime.now(timezone.utc) - timedelta(hours=3)).strftime("%Y-%m-%d")
    es_backfill = any(
        f.get("fecha_mercadopacks") and f["fecha_mercadopacks"][:10] != hoy_art
        for f in filas
    )

    if not es_backfill:
        # Camino de siempre, SIN NINGÚN CAMBIO -- la inmensa mayoría de las
        # corridas (cron cada 10 min procesando el día de hoy).
        for i in range(0, len(filas), LOTE):
            lote = filas[i:i + LOTE]
            client.table("envios").upsert(lote, on_conflict="id_interno").execute()
            print(f"  envios: {min(i + LOTE, len(filas))}/{len(filas)}")
    else:
        # Riesgo B (Fase 0.2): este archivo es de un día pasado -- para
        # los id_interno que YA EXISTEN, no se tocan estado/fecha_estado
        # (pudieron haberse corregido por vincular_choferes_envios.py o
        # los backfill desde que se generó este archivo). Para los que NO
        # existen todavía, se sube la fila COMPLETA como siempre -- nunca
        # se le saca nada a un alta nueva.
        todos_los_ids = [f["id_interno"] for f in filas]
        existentes = set()
        for i in range(0, len(todos_los_ids), LOTE):
            lote_ids = todos_los_ids[i:i + LOTE]
            data = client.table("envios").select("id_interno").in_("id_interno", lote_ids).execute().data
            existentes.update(r["id_interno"] for r in data)
        print(f"  Archivo de un día pasado ({hoy_art} es hoy) -- {len(existentes)}/{len(filas)} "
              f"ya existen: no se les toca estado/fecha_estado.")

        filas_nuevas = [f for f in filas if f["id_interno"] not in existentes]
        filas_existentes = [
            {k: v for k, v in f.items() if k not in COLUMNAS_OPERATIVAS}
            for f in filas if f["id_interno"] in existentes
        ]

        for i in range(0, len(filas_nuevas), LOTE):
            lote = filas_nuevas[i:i + LOTE]
            client.table("envios").upsert(lote, on_conflict="id_interno").execute()
            print(f"  envios (altas nuevas): {min(i + LOTE, len(filas_nuevas))}/{len(filas_nuevas)}")
        for i in range(0, len(filas_existentes), LOTE):
            lote = filas_existentes[i:i + LOTE]
            client.table("envios").upsert(lote, on_conflict="id_interno").execute()
            print(f"  envios (ya existentes, sin tocar estado/fecha_estado): {min(i + LOTE, len(filas_existentes))}/{len(filas_existentes)}")

    for i in range(0, len(filas_contacto), LOTE):
        lote = filas_contacto[i:i + LOTE]
        client.table("envios_contacto_destinatario").upsert(lote, on_conflict="id_interno").execute()
        print(f"  envios_contacto_destinatario: {min(i + LOTE, len(filas_contacto))}/{len(filas_contacto)}")

    print("Listo.")


if __name__ == "__main__":
    main()
