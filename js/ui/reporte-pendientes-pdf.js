// PDF "Pendientes de ingreso" (pedido 2026-12-31): el que se descarga de la
// pantalla y el que sale por mail a las 7 son el MISMO. El bloque entre
// "INICIO COMPARTIDO" y "FIN COMPARTIDO" está copiado tal cual en
// scripts/gmail/flex_pendientes.gs: si se cambia acá, copiarlo allá y volver
// a pegar el script en Google. Escribe el PDF a mano, sin jsPDF ni nada del
// navegador, porque Google Apps Script no tiene ninguna de las dos cosas.
import { fechaART } from "../core/fechas.js";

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

async function cargarMapaBase(){
  try {
    const resp = await fetch("assets/mapa-base-pendientes.jpg");
    if(!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const bytes = new Uint8Array(await resp.arrayBuffer());
    let s = "";
    for(let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return s;
  } catch(e){
    console.error("Reporte de pendientes sin mapa:", e);
    return null;
  }
}

// `datos`: lo que devuelve colectas_pendientes_datos(). Siempre sale el
// reporte completo, sin importar los filtros de la pantalla (como el mail).
export async function descargarReportePendientes(datos){
  const hoy = fechaART(0);
  const pdf = armarPdfPendientes(resumirPendientes(datos, hoy), await cargarMapaBase());
  const url = URL.createObjectURL(new Blob([Uint8Array.from(pdf, c => c.charCodeAt(0))], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `pendientes-de-ingreso-${hoy}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
