/**
 * Pendientes Flex: del mail al sistema (Colectas · Pendientes de ingreso).
 *
 * Corre en Google Apps Script (script.google.com), con la cuenta de Gmail
 * que recibe los mails. Los mails salen a las 06, 12, 18 y 00 hs: el script
 * revisa unos minutos después de cada horario y manda el Excel nuevo.
 *
 * Instalación: pegar este archivo, completar TOKEN_INICIAL y REMITENTE, y ejecutar una
 * sola vez la función "instalar". Esos dos datos no van al repositorio (es público).
 */
const TOKEN_INICIAL = "PEGAR_TOKEN";
const REMITENTE = "PEGAR_REMITENTE"; // en minúsculas
const URL_RPC = "https://pxbovlghjljrbrpjtcpr.supabase.co/rest/v1/rpc/recibir_colectas_pendientes";
const CLAVE_PUBLICA = "sb_publishable_ap5oFuGA3ByxzbewtCVjmA_aP4IRY4M"; // la misma del sitio, es pública
const HORAS = [0, 6, 12, 18];
// Google ejecuta con hasta 15 minutos de diferencia del minuto pedido: la
// primera revisión cae entre y 05 e y 35, y la segunda (entre y 30 e y 60)
// cubre un mail demorado o una falla, sin esperar 6 horas.
const MINUTOS = [20, 45];
const NOMBRE_ARCHIVO = /^flex-pendientes-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2}).*\.xlsx$/i;
const COLUMNAS = {
  "Entrega": "fecha_entrega", "Tamaño": "tamano", "Envío": "tracking", "Venta": "id_venta", "Cuenta": "cuenta",
  "Dirección": "direccion", "Localidad": "localidad", "Provincia": "provincia", "CP": "cp", "Latitud": "latitud",
  "Longitud": "longitud", "Producto": "producto", "SKU": "sku", "Unidades": "unidades",
};

function instalar() {
  if (TOKEN_INICIAL === "PEGAR_TOKEN") throw new Error("Falta completar TOKEN_INICIAL.");
  PropertiesService.getScriptProperties().setProperty("TOKEN", TOKEN_INICIAL);
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === "revisarMails")
    .forEach(t => ScriptApp.deleteTrigger(t));
  HORAS.forEach(hora => MINUTOS.forEach(minuto => {
    ScriptApp.newTrigger("revisarMails").timeBased().everyDays(1).atHour(hora).nearMinute(minuto)
      .inTimezone("America/Argentina/Buenos_Aires").create();
  }));
  revisarMails();
}

function revisarMails() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // la corrida anterior todavía no terminó
  try {
    const props = PropertiesService.getScriptProperties();
    const procesados = JSON.parse(props.getProperty("PROCESADOS") || "[]");
    const errores = [];
    const limite = Date.now() - 3 * 24 * 3600 * 1000;

    const mensajes = GmailApp.search("from:" + REMITENTE + " has:attachment filename:xlsx newer_than:3d", 0, 50)
      .reduce((todos, hilo) => todos.concat(hilo.getMessages()), [])
      .filter(m => m.getFrom().toLowerCase().includes(REMITENTE) && m.getDate().getTime() > limite && !procesados.includes(m.getId()))
      .sort((a, b) => a.getDate() - b.getDate());

    mensajes.forEach(m => {
      try {
        m.getAttachments().filter(a => NOMBRE_ARCHIVO.test(a.getName())).forEach(a => {
          Logger.log(a.getName() + ": " + enviar(a.getName(), leerAdjunto(a)) + " envíos cargados");
        });
        procesados.push(m.getId());
      } catch (e) {
        errores.push(m.getSubject() + ": " + e.message); // se reintenta en la próxima revisión
      }
    });

    props.setProperty("PROCESADOS", JSON.stringify(procesados.slice(-200)));
    Logger.log(mensajes.length ? "Mails revisados: " + mensajes.length : "No hay mails nuevos.");
    // Terminar con error hace que Google avise por mail al dueño del script.
    if (errores.length) throw new Error(errores.join(" | "));
  } finally {
    lock.releaseLock();
  }
}

function leerAdjunto(adjunto) {
  // Un .xlsx es un zip con XML adentro: no hace falta convertirlo en Drive.
  const archivos = {};
  Utilities.unzip(adjunto.copyBlob().setContentType("application/zip")).forEach(b => {
    if (/\.(xml|rels)$/.test(b.getName())) archivos[b.getName()] = b.getDataAsString("UTF-8");
  });
  return leerPedidos(archivos, corteDe(adjunto.getName()));
}

function corteDe(nombre) {
  const m = nombre.match(NOMBRE_ARCHIVO);
  return m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":00-03:00";
}

function enviar(nombre, filas) {
  const r = UrlFetchApp.fetch(URL_RPC, {
    method: "post", contentType: "application/json", muteHttpExceptions: true, headers: { apikey: CLAVE_PUBLICA },
    payload: JSON.stringify({
      p_token: PropertiesService.getScriptProperties().getProperty("TOKEN"),
      p_nombre_archivo: nombre, p_corte: corteDe(nombre), p_filas: filas,
    }),
  });
  if (r.getResponseCode() !== 200) throw new Error("El sistema respondió " + r.getResponseCode() + ": " + r.getContentText().slice(0, 200));
  return Number(r.getContentText());
}

// ----- Lectura del Excel (mismas reglas que js/pantallas/colectas-pendientes.js) -----

function textoXml(s) {
  return s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function textosDe(xml) {
  return textoXml([...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(""));
}
function atributo(etiqueta, nombre) {
  const m = etiqueta.match(new RegExp("\\s" + nombre + '="([^"]*)"'));
  return m ? textoXml(m[1]) : null;
}

function leerHoja(archivos, nombreHoja) {
  const hoja = (archivos["xl/workbook.xml"].match(/<sheet\s[^>]*>/g) || []).find(h => atributo(h, "name") === nombreHoja);
  if (!hoja) throw new Error('El archivo no tiene la hoja "' + nombreHoja + '".');
  const rel = archivos["xl/_rels/workbook.xml.rels"].match(/<Relationship\s[^>]*>/g).find(r => atributo(r, "Id") === atributo(hoja, "r:id"));
  const destino = atributo(rel, "Target");
  const xml = archivos[destino.startsWith("/") ? destino.slice(1) : "xl/" + destino];
  const compartidos = [...(archivos["xl/sharedStrings.xml"] || "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textosDe(m[1]));

  return [...xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)].map(fila => {
    const celdas = [];
    [...fila[1].matchAll(/<c(\s[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].forEach(c => {
      const letras = atributo(c[1], "r").replace(/\d/g, "");
      const columna = [...letras].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1;
      const tipo = atributo(c[1], "t"), contenido = c[2] || "";
      const v = (contenido.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/) || [])[1];
      celdas[columna] = tipo === "inlineStr" ? textosDe(contenido)
        : v === undefined ? null
        : tipo === "s" ? compartidos[Number(v)]
        : tipo === "str" ? textoXml(v) : Number(v);
    });
    return celdas;
  });
}

// "mié 30/12" no trae año: se toma el que deja la fecha más cerca del corte.
function fechaConAnio(valor, corte) {
  const m = String(valor || "").match(/(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  const base = new Date(corte);
  return [-1, 0, 1].map(d => new Date(Date.UTC(base.getUTCFullYear() + d, m[2] - 1, m[1])))
    .sort((a, b) => Math.abs(a - base) - Math.abs(b - base))[0].toISOString().slice(0, 10);
}

function leerPedidos(archivos, corte) {
  const filas = leerHoja(archivos, "Pedidos");
  const encabezado = Array.from(filas.shift() || [], c => String(c == null ? "" : c).trim());
  const faltan = Object.keys(COLUMNAS).filter(c => !encabezado.includes(c));
  if (faltan.length) throw new Error("Faltan columnas en el Excel: " + faltan.join(", "));

  return filas.filter(f => f[encabezado.indexOf("Envío")]).map(f => {
    const e = {};
    Object.keys(COLUMNAS).forEach(titulo => {
      const v = f[encabezado.indexOf(titulo)];
      e[COLUMNAS[titulo]] = v === undefined ? null : v;
    });
    ["tracking", "id_venta", "cp", "sku"].forEach(c => { if (e[c] != null) e[c] = String(e[c]).trim(); });
    ["latitud", "longitud", "unidades"].forEach(c => { if (typeof e[c] !== "number") e[c] = null; });
    e.fecha_entrega = fechaConAnio(e.fecha_entrega, corte);
    if (!["Grande", "Chico", "Sin clasificar"].includes(e.tamano)) e.tamano = "Sin clasificar";
    return e;
  });
}
