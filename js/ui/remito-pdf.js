// PDF de Remito (devolución a tienda) — un remito es una sola página con
// el listado de envíos, a diferencia del informe multi-tabla de
// Liquidación (js/ui/liquidacion-vista.js), de donde se reutiliza la
// paleta de marca y el logo. jsPDF + autotable ya están cargados
// globalmente en index.html (misma dependencia que usa Liquidación).
import { formatearFechaHora, tituloTexto } from "../core/formato.js";

// Mismos valores que liquidacion-vista.js (Manual de Marca Mercado Packs)
// — se repiten acá (no se importan) porque esas constantes no están
// exportadas y no vale la pena tocar ese archivo por esto.
const PDF_DORADO = [245, 177, 6];
const PDF_NEGRO = [17, 17, 17];
const PDF_GRIS_TEXTO = [110, 110, 110];
const PDF_GRIS_CLARO = [239, 239, 239];

function cargarLogoPdf(){
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = "assets/logo-mp.png";
  });
}

// `remito`: { id, cliente, cantidad_envios, creado_en }.
// `filas`: [{ tracking, localidad, motivo_cierre }] — ya resueltas por el
// que llama (remitos.js), sea desde la selección recién hecha o desde el
// historial (remito_detalle + envios).
export async function generarPdfRemito({ remito, filas }){
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const anchoPagina = doc.internal.pageSize.getWidth();
  const altoPagina = doc.internal.pageSize.getHeight();
  const logo = await cargarLogoPdf();

  function dibujarMarco(){
    doc.setFillColor(...PDF_NEGRO);
    doc.roundedRect(10, 8, anchoPagina - 20, 20, 2, 2, "F");
    if(logo) doc.addImage(logo, "PNG", 14, 11.5, 13, 13);
    doc.setTextColor(255, 255, 255);
    doc.setFont(undefined, "bold"); doc.setFontSize(13);
    doc.text("MERCADO", 31, 16.5);
    doc.setTextColor(...PDF_DORADO);
    doc.text("PACKS", 31 + doc.getTextWidth("MERCADO "), 16.5);
    doc.setTextColor(200, 200, 200);
    doc.setFont(undefined, "normal"); doc.setFontSize(7);
    doc.text("Av. San Juan Bautista de la Salle 2262, CABA · (+54) 9 11 3305 1991", 31, 21.5);

    doc.setFont(undefined, "bold"); doc.setFontSize(10);
    doc.setTextColor(...PDF_DORADO);
    doc.text(`REMITO N° ${remito.id}`, anchoPagina - 14, 16, { align: "right" });
    doc.setTextColor(200, 200, 200); doc.setFont(undefined, "normal"); doc.setFontSize(8);
    doc.text(formatearFechaHora(remito.creado_en), anchoPagina - 14, 21.5, { align: "right" });

    const pagina = doc.internal.getNumberOfPages();
    doc.setFontSize(7.5); doc.setTextColor(...PDF_GRIS_TEXTO); doc.setFont(undefined, "normal");
    doc.text(`Mercado Packs · Remito ${tituloTexto(remito.cliente) || ""}`, 10, altoPagina - 7);
    doc.text(`Página ${pagina}`, anchoPagina - 10, altoPagina - 7, { align: "right" });
  }

  dibujarMarco();

  doc.setTextColor(...PDF_NEGRO);
  doc.setFont(undefined, "bold"); doc.setFontSize(13);
  doc.text(tituloTexto(remito.cliente) || "", 10, 36);
  doc.setFont(undefined, "normal"); doc.setFontSize(9);
  doc.setTextColor(...PDF_GRIS_TEXTO);
  doc.text(`Devolución a tienda · ${filas.length} envío${filas.length === 1 ? "" : "s"}`, 10, 41);

  doc.autoTable({
    startY: 48,
    margin: { top: 32, bottom: 30, left: 10, right: 10 },
    head: [["Tracking", "Localidad", "Motivo"]],
    body: filas.map(f => [f.tracking || "—", tituloTexto(f.localidad) || "—", f.motivo_cierre || "—"]),
    styles: { fontSize: 8.5, cellPadding: 2.5, textColor: PDF_NEGRO },
    headStyles: { fillColor: PDF_DORADO, textColor: PDF_NEGRO, fontStyle: "bold" },
    alternateRowStyles: { fillColor: PDF_GRIS_CLARO },
    theme: "grid",
    didDrawPage: dibujarMarco,
  });

  // Espacio de firma/aclaración al pie de la última página (práctica
  // habitual en un remito en papel) — se dibuja después de autoTable para
  // no pisarse si el detalle ocupa más de una hoja.
  const yFirma = altoPagina - 28;
  doc.setDrawColor(...PDF_GRIS_TEXTO);
  doc.line(14, yFirma, 90, yFirma);
  doc.line(anchoPagina - 90, yFirma, anchoPagina - 14, yFirma);
  doc.setFontSize(8); doc.setTextColor(...PDF_GRIS_TEXTO); doc.setFont(undefined, "normal");
  doc.text("Firma", 14, yFirma + 5);
  doc.text("Aclaración", anchoPagina - 90, yFirma + 5);

  window.open(doc.output("bloburl"), "_blank");
}
