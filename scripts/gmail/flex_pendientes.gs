/**
 * Pendientes Flex: del mail al sistema (Colectas · Pendientes de ingreso).
 *
 * Corre en Google Apps Script (script.google.com), con la cuenta de Gmail
 * que recibe los mails. Los mails salen a las 06, 12, 18 y 00 hs: el script
 * revisa unos minutos después de cada horario y manda el Excel nuevo.
 *
 * A las 7 envía el reporte de pendientes en PDF a DESTINATARIO.
 *
 * Instalación: pegar este archivo, completar los datos "PEGAR_..." y
 * ejecutar una vez la función "instalar". Esos datos no van al repositorio
 * (es público). El token queda guardado en el proyecto: al actualizar el
 * script no hace falta volver a ponerlo.
 * "probarReporte" envía el reporte solo a la cuenta que ejecuta el script.
 */
const TOKEN_INICIAL = "PEGAR_TOKEN";
const REMITENTE = "PEGAR_REMITENTE"; // en minúsculas
const DESTINATARIO = "PEGAR_DESTINATARIO"; // recibe el reporte de las 7
const URL_BASE = "https://pxbovlghjljrbrpjtcpr.supabase.co/rest/v1/rpc/";
const URL_MAPA = "https://mercadopacks.github.io/Sistema/assets/mapa-base-pendientes.jpg";
const CLAVE_PUBLICA = "sb_publishable_ap5oFuGA3ByxzbewtCVjmA_aP4IRY4M"; // la misma del sitio, es pública
const ZONA_HORARIA = "America/Argentina/Buenos_Aires";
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
  const props = PropertiesService.getScriptProperties();
  if (TOKEN_INICIAL !== "PEGAR_TOKEN") props.setProperty("TOKEN", TOKEN_INICIAL);
  if (!props.getProperty("TOKEN")) throw new Error("Falta completar TOKEN_INICIAL.");
  if (!REMITENTE.includes("@") || !DESTINATARIO.includes("@")) throw new Error("Falta completar REMITENTE o DESTINATARIO.");
  ScriptApp.getProjectTriggers()
    .filter(t => ["revisarMails", "enviarReporteDiario"].includes(t.getHandlerFunction()))
    .forEach(t => ScriptApp.deleteTrigger(t));
  HORAS.forEach(hora => MINUTOS.forEach(minuto => {
    ScriptApp.newTrigger("revisarMails").timeBased().everyDays(1).atHour(hora).nearMinute(minuto)
      .inTimezone(ZONA_HORARIA).create();
  }));
  ScriptApp.newTrigger("enviarReporteDiario").timeBased().everyDays(1).atHour(7).nearMinute(5)
    .inTimezone(ZONA_HORARIA).create();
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
  return llamar("recibir_colectas_pendientes", { p_nombre_archivo: nombre, p_corte: corteDe(nombre), p_filas: filas });
}

function llamar(funcion, datos) {
  const r = UrlFetchApp.fetch(URL_BASE + funcion, {
    method: "post", contentType: "application/json", muteHttpExceptions: true, headers: { apikey: CLAVE_PUBLICA },
    payload: JSON.stringify(Object.assign({ p_token: PropertiesService.getScriptProperties().getProperty("TOKEN") }, datos)),
  });
  if (r.getResponseCode() !== 200) throw new Error("El sistema respondió " + r.getResponseCode() + ": " + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

// ----- Reporte diario en PDF -----

function enviarReporteDiario() {
  const props = PropertiesService.getScriptProperties();
  const hoy = Utilities.formatDate(new Date(), ZONA_HORARIA, "yyyy-MM-dd");
  if (props.getProperty("ULTIMO_REPORTE") === hoy) return; // nunca dos veces el mismo día
  // Por si el Excel de las 6 llegó tarde. Si falla, el reporte sale igual
  // con el último archivo cargado, y avisa de qué hora es.
  try { revisarMails(); } catch (e) { Logger.log("Aviso al revisar mails: " + e.message); }
  enviarReporte(DESTINATARIO, hoy);
  props.setProperty("ULTIMO_REPORTE", hoy);
}

function probarReporte() {
  enviarReporte(Session.getEffectiveUser().getEmail(), Utilities.formatDate(new Date(), ZONA_HORARIA, "yyyy-MM-dd"));
}

function enviarReporte(para, hoy) {
  const datos = llamar("leer_colectas_pendientes", {});
  if (!datos) throw new Error("Todavía no hay ningún archivo de pendientes cargado.");
  const r = resumirPendientes(datos, hoy);
  const bytes = Array.from(armarPdfPendientes(r, mapaBase()), c => (c.charCodeAt(0) << 24) >> 24); // Google usa bytes con signo
  const pdf = Utilities.newBlob(bytes, "application/pdf", "pendientes-de-ingreso-" + hoy + ".pdf");
  GmailApp.sendEmail(para, asuntoReporte(r), textoReporte(r), { attachments: [pdf], name: "Mercado Packs" });
  Logger.log("Reporte enviado a " + para + ": " + r.total.cantidad + " pendientes");
}

// La misma imagen que usa la pantalla. Si no se puede bajar, el reporte sale
// sin mapa en vez de no salir.
function mapaBase() {
  try {
    const r = UrlFetchApp.fetch(URL_MAPA, { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error("respondió " + r.getResponseCode());
    return r.getContent().map(b => String.fromCharCode(b & 255)).join("");
  } catch (e) {
    Logger.log("Reporte sin mapa: " + e.message);
    return null;
  }
}

function asuntoReporte(r) {
  return (r.corteDeHoy ? "" : "ATENCIÓN, datos viejos - ") + "Pendientes de ingreso " + fechaAR(r.hoy) + ": "
    + plural(r.total.cantidad, "paquete", "paquetes") + " (" + plural(r.total.grandes, "grande", "grandes") + ")";
}

function textoReporte(r) {
  const linea = g => plural(g.cantidad, "paquete", "paquetes") + " (" + [plural(g.grandes, "grande", "grandes"), plural(g.chicos, "chico", "chicos")]
    .concat(g.sin ? [g.sin + " sin clasificar"] : []).join(", ") + ")";
  const entrega = f => fechaAR(f) + (f === r.hoy ? " (hoy)" : f < r.hoy ? " (atrasado)" : "");
  return ["Buen día,", "", "Paquetes pendientes de ingreso: " + linea(r.total) + "."]
    .concat(avisosReporte(r).map(a => "Atención: " + a), r.total.cantidad ? ["", "Por fecha de entrega:"] : [],
      r.entregas.map(g => "- " + entrega(g.nombre) + ": " + linea(g)),
      ["", "En el PDF adjunto está el mapa y el detalle por localidad.", "",
        "Archivo usado: " + r.corteTexto + ". Ya se descontaron los que ingresaron después."]).join("\n");
}

// ----- PDF: copia exacta de js/ui/reporte-pendientes-pdf.js, no editar acá -----

// ===== INICIO COMPARTIDO =====
// Mapa de fondo: assets/mapa-base-pendientes.jpg, imágenes de OpenStreetMap
// en zoom 10. x/y son la esquina superior izquierda en píxeles del mundo;
// los puntos se dibujan encima con la misma proyección (Mercator).
const MAPA_BASE = { x: 87872, y: 157484, ancho: 1160, alto: 900, mundo: 256 * 1024 };
const COLOR_REPORTE = {
  negro: [17, 17, 17], gris: [102, 102, 102], borde: [221, 221, 221], rojo: [192, 57, 43], blanco: [255, 255, 255],
  "Grande": [217, 72, 15], "Chico": [31, 111, 178], "Sin clasificar": [119, 119, 119],
};
// Ancho de cada letra en Helvetica (códigos 32 a 126, milésimas del cuerpo),
// para alinear a la derecha y centrar.
const ANCHO_NORMAL = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const ANCHO_NEGRITA = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

function fechaAR(f) { return /^\d{4}-\d{2}-\d{2}/.test(f || "") ? f.slice(8, 10) + "/" + f.slice(5, 7) + "/" + f.slice(0, 4) : "Sin fecha"; }
function plural(n, uno, varios) { return n + " " + (n === 1 ? uno : varios); }

function resumirPendientes(datos, hoy) {
  const corte = new Date(new Date(datos.corte).getTime() - 3 * 3600 * 1000).toISOString(); // hora argentina
  const pendientes = datos.envios.filter(e => !e.estado_sistema);
  const contar = lista => ({
    cantidad: lista.length,
    grandes: lista.filter(e => e.tamano === "Grande").length,
    chicos: lista.filter(e => e.tamano === "Chico").length,
    sin: lista.filter(e => e.tamano === "Sin clasificar").length,
  });
  const agrupar = campo => {
    const grupos = {};
    pendientes.forEach(e => { const k = e[campo] || "Sin dato"; (grupos[k] = grupos[k] || []).push(e); });
    return Object.keys(grupos).map(k => Object.assign({ nombre: k }, contar(grupos[k])));
  };
  const alfabetico = (a, b) => (a.nombre < b.nombre ? -1 : a.nombre > b.nombre ? 1 : 0);
  return {
    hoy, pendientes, total: contar(pendientes), ingresados: datos.envios.length - pendientes.length,
    corteDeHoy: corte.slice(0, 10) === hoy, corteTexto: fechaAR(corte) + " a las " + corte.slice(11, 16),
    atrasados: pendientes.filter(e => e.fecha_entrega && e.fecha_entrega < hoy).length,
    entregas: agrupar("fecha_entrega").sort(alfabetico),
    localidades: agrupar("localidad").sort((a, b) => b.cantidad - a.cantidad || alfabetico(a, b)),
  };
}

function avisosReporte(r) {
  const avisos = [];
  if (!r.corteDeHoy) avisos.push("Hoy no llegó ningún archivo de pendientes. Los datos son del " + r.corteTexto + ".");
  if (r.atrasados) avisos.push(plural(r.atrasados, "paquete tiene", "paquetes tienen") + " la fecha de entrega vencida y todavía no " + (r.atrasados === 1 ? "ingresó." : "ingresaron."));
  return avisos;
}

// `jpeg`: el mapa de fondo como texto binario (un carácter por byte), o null
// para que salga sin mapa. Devuelve el PDF también como texto binario.
function armarPdfPendientes(r, jpeg) {
  const MM = 72 / 25.4, ALTO = 297, IZQ = 14, ANCHO = 182, PISO = 283;
  const paginas = [];
  let hoja, y;
  const n = v => String(Math.round(v * 100) / 100);
  const px = v => n(v * MM), py = v => n((ALTO - v) * MM);
  const color = (c, op) => c.map(v => n(v / 255)).join(" ") + " " + op;
  const nuevaHoja = () => { hoja = []; paginas.push(hoja); y = 20; };
  const texto = (s, x, yy, tam, op) => {
    const o = op || {}, anchos = o.negrita ? ANCHO_NEGRITA : ANCHO_NORMAL;
    s = String(s).replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
    const ancho = [...s].reduce((t, l) => t + (anchos[l.normalize("NFD").charCodeAt(0) - 32] || 556), 0) * tam / 1000 / MM;
    const x0 = o.alinear === "derecha" ? x - ancho : o.alinear === "centro" ? x - ancho / 2 : x;
    hoja.push("BT /" + (o.negrita ? "F2 " : "F1 ") + tam + " Tf " + color(o.color || COLOR_REPORTE.negro, "rg") + " "
      + px(x0) + " " + py(yy) + " Td (" + s.replace(/[\\()]/g, "\\$&") + ") Tj ET");
  };
  const rectangulo = (x, yy, w, h, c) => hoja.push(color(c, "rg") + " " + px(x) + " " + py(yy + h) + " " + n(w * MM) + " " + n(h * MM) + " re f");
  const linea = (x1, y1, x2, y2) => hoja.push(color(COLOR_REPORTE.borde, "RG") + " 0.6 w " + px(x1) + " " + py(y1) + " m " + px(x2) + " " + py(y2) + " l S");
  const punto = (x, yy, radio, c) => {
    const X = x * MM, Y = (ALTO - yy) * MM, R = radio * MM, K = R * 0.5523;
    const curva = (...v) => v.map(n).join(" ") + " c ";
    hoja.push(color(c, "rg") + " 1 1 1 RG 0.6 w " + n(X + R) + " " + n(Y) + " m " + curva(X + R, Y + K, X + K, Y + R, X, Y + R) + curva(X - K, Y + R, X - R, Y + K, X - R, Y)
      + curva(X - R, Y - K, X - K, Y - R, X, Y - R) + curva(X + K, Y - R, X + R, Y - K, X + R, Y) + "b");
  };
  const titulo = s => { y += 9; texto(s, IZQ, y, 12, { negrita: true }); y += 3; };

  nuevaHoja();
  texto("Pendientes de ingreso - " + fechaAR(r.hoy), IZQ, y, 16, { negrita: true });
  y += 5.5;
  texto("Mercado Packs. Archivo del " + r.corteTexto + ", descontados los que ya ingresaron.", IZQ, y, 8, { color: COLOR_REPORTE.gris });
  y += 4;
  avisosReporte(r).forEach(a => { y += 2; texto("Atención: " + a, IZQ, y, 9, { color: COLOR_REPORTE.rojo, negrita: true }); y += 3.5; });

  const casillas = [["Pendientes", r.total.cantidad, "negro"], ["Grandes", r.total.grandes, "Grande"], ["Chicos", r.total.chicos, "Chico"],
    ["Sin clasificar", r.total.sin, "Sin clasificar"], ["Ya ingresados", r.ingresados, "negro"]];
  const lado = ANCHO / casillas.length;
  casillas.forEach(([etiqueta, valor, c], i) => {
    const centro = IZQ + (i + 0.5) * lado;
    texto(etiqueta, centro, y + 5, 8, { color: COLOR_REPORTE.gris, alinear: "centro" });
    texto(valor, centro, y + 12.5, 17, { color: COLOR_REPORTE[c], negrita: true, alinear: "centro" });
  });
  for (let i = 0; i <= casillas.length; i++) linea(IZQ + i * lado, y, IZQ + i * lado, y + 16);
  linea(IZQ, y, IZQ + ANCHO, y); linea(IZQ, y + 16, IZQ + ANCHO, y + 16);
  y += 16;

  if (!r.total.cantidad) {
    texto("No hay paquetes pendientes.", IZQ, y + 10, 10);
  } else {
    if (jpeg) {
      titulo("Mapa de entregas");
      const escala = ANCHO / MAPA_BASE.ancho, alto = MAPA_BASE.alto * escala, arriba = y;
      hoja.push("q " + n(ANCHO * MM) + " 0 0 " + n(alto * MM) + " " + px(IZQ) + " " + py(arriba + alto) + " cm /Mapa Do Q");
      let fuera = 0;
      // Los grandes al final, para que queden por encima de los chicos.
      ["Sin clasificar", "Chico", "Grande"].forEach(t => r.pendientes.filter(e => e.tamano === t).forEach(e => {
        const x = (e.longitud + 180) / 360 * MAPA_BASE.mundo - MAPA_BASE.x;
        const v = (1 - Math.asinh(Math.tan(e.latitud * Math.PI / 180)) / Math.PI) / 2 * MAPA_BASE.mundo - MAPA_BASE.y;
        if (e.latitud == null || e.longitud == null || x < 0 || v < 0 || x > MAPA_BASE.ancho || v > MAPA_BASE.alto) { fuera++; return; }
        punto(IZQ + x * escala, arriba + v * escala, t === "Grande" ? 1.35 : 1, COLOR_REPORTE[t]);
      }));
      y += alto + 4;
      texto("Naranja: grandes. Azul: chicos. Gris: sin clasificar." + (fuera ? " " + plural(fuera, "envío queda", "envíos quedan") + " fuera del mapa." : ""), IZQ, y, 8, { color: COLOR_REPORTE.gris });
      texto("Mapa: © OpenStreetMap", IZQ + ANCHO, y, 8, { color: COLOR_REPORTE.gris, alinear: "derecha" });
    }
    const ALTO_FILA = 6, columnas = [IZQ + 92, IZQ + 119, IZQ + 146, IZQ + ANCHO - 1.5];
    const encabezado = () => {
      rectangulo(IZQ, y, ANCHO, ALTO_FILA, COLOR_REPORTE.negro);
      const o = { color: COLOR_REPORTE.blanco, negrita: true };
      texto("Localidad", IZQ + 1.5, y + 4.1, 8, o);
      ["Total", "Grandes", "Chicos", "Sin clasificar"].forEach((t, i) => texto(t, columnas[i], y + 4.1, 8, Object.assign({ alinear: "derecha" }, o)));
      y += ALTO_FILA;
    };
    titulo("Por localidad de entrega");
    encabezado();
    r.localidades.forEach(g => {
      if (y + ALTO_FILA > PISO) { nuevaHoja(); y = 14; encabezado(); }
      texto(g.nombre.toLowerCase().replace(/(^|\s)\p{L}/gu, l => l.toUpperCase()), IZQ + 1.5, y + 4.1, 8);
      [g.cantidad, g.grandes, g.chicos, g.sin].forEach((v, i) => texto(v || "-", columnas[i], y + 4.1, 8, { alinear: "derecha", negrita: i === 0 }));
      y += ALTO_FILA;
      linea(IZQ, y, IZQ + ANCHO, y);
    });
  }
  paginas.forEach((p, i) => { hoja = p; texto("Página " + (i + 1) + " de " + paginas.length, IZQ + ANCHO, 290, 7.5, { color: COLOR_REPORTE.gris, alinear: "derecha" }); });

  const fuente = f => "<< /Type /Font /Subtype /Type1 /BaseFont /" + f + " /Encoding /WinAnsiEncoding >>";
  const flujo = (dic, s) => "<< " + dic + "/Length " + s.length + " >>\nstream\n" + s + "\nendstream";
  const objetos = ["<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " + paginas.length + " /Kids [" + paginas.map((_, i) => (6 + 2 * i) + " 0 R").join(" ") + "] >>",
    fuente("Helvetica"), fuente("Helvetica-Bold"),
    jpeg ? flujo("/Type /XObject /Subtype /Image /Width " + MAPA_BASE.ancho + " /Height " + MAPA_BASE.alto + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ", jpeg) : "null"];
  paginas.forEach((p, i) => {
    objetos.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + n(210 * MM) + " " + n(ALTO * MM) + "] /Contents " + (7 + 2 * i) + " 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >>"
      + (jpeg ? " /XObject << /Mapa 5 0 R >>" : "") + " >> >>", flujo("", p.join("\n")));
  });
  let pdf = "%PDF-1.4\n";
  const lugares = objetos.map((o, i) => { const d = pdf.length; pdf += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; return d; });
  const indice = pdf.length;
  return pdf + "xref\n0 " + (objetos.length + 1) + "\n0000000000 65535 f \n" + lugares.map(d => String(d).padStart(10, "0") + " 00000 n \n").join("")
    + "trailer\n<< /Size " + (objetos.length + 1) + " /Root 1 0 R >>\nstartxref\n" + indice + "\n%%EOF\n";
}
// ===== FIN COMPARTIDO =====

// ----- Lectura del Excel -----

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
