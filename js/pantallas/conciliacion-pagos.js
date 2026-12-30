// Conciliación de Pagos (pedido 2026-12-28): reemplaza la hoja
// Pagos_Repartidores + Apps Script de la planilla vieja de Liquidación
// Repartidores. Reparte el pago de una liquidación YA GENERADA entre hasta
// 3 clientes/fletes que le transfieren directo al repartidor (muchos
// repartidores no cobran de Mercadopacks sino de 1-3 tiendas puntuales +
// el resto de Mercadopacks), genera un .xlsx por tienda a transferir, y
// registra quién pagó y cuándo (liquidaciones_repartidores.pagado/
// fecha_pago/quien_pago, ya existían pensados para esto).
import { sb } from "../core/supabase.js";
import { formatearFecha, formatearMoneda, tituloTexto } from "../core/formato.js";
import { mostrarAviso } from "../ui/dialogos.js";
import { crearComboGenerico } from "../ui/combos.js";
import { fechaART, lunesDeSemana } from "../core/fechas.js";

const CLIENTE_MERCADOPACKS = "MERCADOPACKS";

function sumarDias(fechaStr, n){
  const d = new Date(fechaStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function periodoDesde(fechaReferencia){
  const inicio = lunesDeSemana(fechaReferencia);
  return { inicio, fin: sumarDias(inicio, 6) };
}

const stateConciliacion = { fechaReferencia: null, busqueda: "", filas: [], clientesOpciones: [] };

async function repoblarComboPeriodoConciliacion(){
  const wrap = document.getElementById("combo-conciliacion-pagos-periodo-wrap");
  const actual = stateConciliacion.fechaReferencia;

  // Solo semanas con AL MENOS una liquidación ya generada (mismo criterio
  // que leerRegistroPagos_ de la planilla vieja) -- no tiene sentido
  // conciliar un pago que todavía no se generó.
  const { data, error } = await sb.from("liquidaciones_repartidores").select("fecha_inicio").eq("estado", "generada");
  if(error) console.error("Error cargando semanas generadas:", error);

  const fechas = [...new Set((data || []).map(r => r.fecha_inicio))].sort((a, b) => b.localeCompare(a));
  if(!actual && fechas.length) stateConciliacion.fechaReferencia = fechas[0];
  const elegido = stateConciliacion.fechaReferencia || actual;

  if(!fechas.length){
    wrap.innerHTML = `<span class="texto-muted" style="font-size:13px;">No hay liquidaciones generadas todavía.</span>`;
    return;
  }

  const opciones = fechas.map(fecha => {
    const p = periodoDesde(fecha);
    return { valor: fecha, texto: `${formatearFecha(p.inicio)} a ${formatearFecha(p.fin)}` };
  });
  const pActual = periodoDesde(elegido);
  const textoActual = `${formatearFecha(pActual.inicio)} a ${formatearFecha(pActual.fin)}`;
  wrap.innerHTML = `
    <div class="combo-filtro" id="combo-conciliacion-pagos-periodo">
      <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">${textoActual}</button>
      <ul class="combo-filtro-lista" role="listbox" hidden>
        ${opciones.map(o => `<li data-valor="${o.valor}" ${o.valor === elegido ? 'aria-selected="true"' : ""}>${o.texto}</li>`).join("")}
      </ul>
    </div>
  `;
  crearComboGenerico("combo-conciliacion-pagos-periodo", (valor)=>{
    stateConciliacion.fechaReferencia = valor;
    buscarConciliacionPagos();
  });
}

async function cargarClientesOpciones(){
  const { data, error } = await sb.from("lightdata_clientes").select("did,nombre_fantasia").eq("habilitado", true).order("nombre_fantasia");
  if(error){ console.error("Error cargando clientes para Conciliación de Pagos:", error); return; }
  stateConciliacion.clientesOpciones = (data || []).map(c => ({ did: c.did, texto: tituloTexto(c.nombre_fantasia) }));
}

export async function prepararConciliacionPagos(){
  if(!stateConciliacion.fechaReferencia) stateConciliacion.fechaReferencia = lunesDeSemana(sumarDias(fechaART(0), -7));
  await cargarClientesOpciones();
  await repoblarComboPeriodoConciliacion();
  await buscarConciliacionPagos();
}

async function buscarConciliacionPagos(){
  const tbody = document.getElementById("tabla-conciliacion-pagos-repartidores");
  tbody.innerHTML = `<tr><td colspan="14" class="sin-datos">Cargando…</td></tr>`;
  const p = periodoDesde(stateConciliacion.fechaReferencia);

  const { data: liquidaciones, error: errLiq } = await sb.from("liquidaciones_repartidores")
    .select("id,chofer_id,monto_a_pagar,pagado,fecha_pago,quien_pago")
    .eq("fecha_inicio", p.inicio).eq("fecha_fin", p.fin).eq("estado", "generada").gt("monto_a_pagar", 0);
  if(errLiq){ console.error("Error cargando liquidaciones generadas:", errLiq); tbody.innerHTML = `<tr><td colspan="14" class="sin-datos">No se pudo cargar. <button type="button" class="btn-filtrar" id="btn-reintentar-conciliacion-pagos">Reintentar</button></td></tr>`; document.getElementById("btn-reintentar-conciliacion-pagos")?.addEventListener("click", buscarConciliacionPagos); return; }

  if(!liquidaciones || !liquidaciones.length){
    stateConciliacion.filas = [];
    renderConciliacionPagos();
    return;
  }

  const choferIds = liquidaciones.map(l => l.chofer_id);
  const liquidacionIds = liquidaciones.map(l => l.id);
  const [{ data: choferes, error: errChof }, { data: conciliaciones, error: errConc }] = await Promise.all([
    sb.from("choferes_roster").select("id,nombre,cuit,alias_pago,cbu").in("id", choferIds),
    sb.from("liquidacion_repartidor_conciliacion").select("*").in("liquidacion_repartidor_id", liquidacionIds),
  ]);
  if(errChof) console.error("Error cargando datos de repartidores:", errChof);
  if(errConc) console.error("Error cargando conciliaciones existentes:", errConc);

  const choferesPorId = {};
  (choferes || []).forEach(c => { choferesPorId[c.id] = c; });
  const conciliacionPorLiq = {};
  (conciliaciones || []).forEach(c => { conciliacionPorLiq[c.liquidacion_repartidor_id] = c; });

  stateConciliacion.filas = liquidaciones.map(l => {
    const chofer = choferesPorId[l.chofer_id] || {};
    const conc = conciliacionPorLiq[l.id] || {};
    return {
      liquidacionId: l.id, chofer_id: l.chofer_id, repartidor: chofer.nombre || `#${l.chofer_id}`,
      cuit: chofer.cuit || "", alias_pago: chofer.alias_pago || "", cbu: chofer.cbu || "",
      total: Number(l.monto_a_pagar) || 0,
      cliente_1: conc.cliente_1 || "", monto_1: conc.monto_1 != null ? Number(conc.monto_1) : null,
      cliente_2: conc.cliente_2 || "", monto_2: conc.monto_2 != null ? Number(conc.monto_2) : null,
      cliente_3: conc.cliente_3 || "", monto_3: conc.monto_3 != null ? Number(conc.monto_3) : null,
      pagado: !!l.pagado, fecha_pago: l.fecha_pago || "",
    };
  }).sort((a, b) => a.repartidor.localeCompare(b.repartidor));
  renderConciliacionPagos();
}

// Combo propio (con buscador automático a partir de 8 opciones, ver
// crearComboGenerico) en vez de <select> nativo -- Cliente es un dato de
// lista cerrada (lightdata_clientes), no texto libre.
function comboClienteHtml(id, seleccion){
  const label = !seleccion ? "— Elegir —" : seleccion;
  const liFijos = [
    `<li data-valor="" ${!seleccion ? 'aria-selected="true"' : ""}>— Elegir —</li>`,
    `<li data-valor="${CLIENTE_MERCADOPACKS}" ${seleccion === CLIENTE_MERCADOPACKS ? 'aria-selected="true"' : ""}>${CLIENTE_MERCADOPACKS}</li>`,
  ];
  const liResto = stateConciliacion.clientesOpciones.map(c => `<li data-valor="${c.texto}" ${seleccion === c.texto ? 'aria-selected="true"' : ""}>${c.texto}</li>`);
  return `
    <div class="combo-filtro" id="${id}">
      <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">${label}</button>
      <ul class="combo-filtro-lista" role="listbox" hidden>
        ${liFijos.concat(liResto).join("")}
      </ul>
    </div>`;
}

function renderConciliacionPagos(){
  const tbody = document.getElementById("tabla-conciliacion-pagos-repartidores");
  const totalEl = document.getElementById("total-conciliacion-pagos-repartidores");
  const total = stateConciliacion.filas.length;
  totalEl.textContent = total ? `${total} repartidor${total === 1 ? "" : "es"}` : "";
  const busqueda = stateConciliacion.busqueda || "";
  const filas = stateConciliacion.filas.filter(f => !busqueda || f.repartidor.toLowerCase().includes(busqueda));
  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="14" class="sin-datos">${stateConciliacion.filas.length ? "Sin resultados para la búsqueda." : "No hay liquidaciones generadas con monto a pagar en este período."}</td></tr>`;
    return;
  }
  tbody.innerHTML = filas.map(f => {
    const diferencia = f.total - (Number(f.monto_1) || 0) - (Number(f.monto_2) || 0) - (Number(f.monto_3) || 0);
    return `
    <tr data-liquidacion-id="${f.liquidacionId}">
      <td>${tituloTexto(f.repartidor)}</td>
      <td>${f.cuit || "—"}</td>
      <td>${f.alias_pago || "—"}</td>
      <td>${f.cbu || "—"}</td>
      <td>${formatearMoneda(f.total)}</td>
      <td>${comboClienteHtml(`conc-cliente-${f.liquidacionId}-1`, f.cliente_1)}</td>
      <td><input class="cel-input conc-monto" data-slot="1" type="number" step="0.01" value="${f.monto_1 != null ? f.monto_1 : ""}" /></td>
      <td>${comboClienteHtml(`conc-cliente-${f.liquidacionId}-2`, f.cliente_2)}</td>
      <td><input class="cel-input conc-monto" data-slot="2" type="number" step="0.01" value="${f.monto_2 != null ? f.monto_2 : ""}" /></td>
      <td>${comboClienteHtml(`conc-cliente-${f.liquidacionId}-3`, f.cliente_3)}</td>
      <td><input class="cel-input conc-monto" data-slot="3" type="number" step="0.01" value="${f.monto_3 != null ? f.monto_3 : ""}" /></td>
      <td class="conc-diferencia" style="${Math.abs(diferencia) > 0.5 ? "color:#c5221f; font-weight:600;" : ""}">${formatearMoneda(diferencia)}</td>
      <td><input class="conc-pagado" type="checkbox" ${f.pagado ? "checked" : ""} /></td>
      <td><input class="cel-input conc-fecha-pago" type="date" value="${f.fecha_pago || ""}" ${f.pagado ? "" : "disabled"} /></td>
    </tr>`;
  }).join("");

  filas.forEach(f => {
    [1, 2, 3].forEach(slot => {
      crearComboGenerico(`conc-cliente-${f.liquidacionId}-${slot}`, async (valor)=>{
        f[`cliente_${slot}`] = valor || "";
        renderConciliacionPagos();
        await guardarConciliacionFila(f);
      });
    });
  });
}

function filaDesdeEvento(target){
  const tr = target.closest("tr[data-liquidacion-id]");
  if(!tr) return null;
  const liquidacionId = Number(tr.dataset.liquidacionId);
  return { tr, fila: stateConciliacion.filas.find(f => f.liquidacionId === liquidacionId) };
}

async function guardarConciliacionFila(fila){
  const payload = {
    liquidacion_repartidor_id: fila.liquidacionId,
    cliente_1: fila.cliente_1 || null, monto_1: fila.monto_1,
    cliente_2: fila.cliente_2 || null, monto_2: fila.monto_2,
    cliente_3: fila.cliente_3 || null, monto_3: fila.monto_3,
    actualizado_en: new Date().toISOString(),
  };
  const { error: errConc } = await sb.from("liquidacion_repartidor_conciliacion").upsert(payload, { onConflict: "liquidacion_repartidor_id" });
  if(errConc){ console.error("Error guardando conciliación:", errConc); await mostrarAviso("No se pudo guardar. Revisá la consola para más detalle."); return; }

  // Quién pagó = unión de Cliente 1/2/3 no vacíos -- equivalente a
  // sincronizarQuienPago() de la planilla vieja, pero automático en cada
  // guardado en vez de un botón aparte.
  const quienPago = [fila.cliente_1, fila.cliente_2, fila.cliente_3].filter(Boolean).join("/") || null;
  const { error: errLiq } = await sb.from("liquidaciones_repartidores").update({
    quien_pago: quienPago, pagado: fila.pagado, fecha_pago: fila.pagado ? (fila.fecha_pago || null) : null,
  }).eq("id", fila.liquidacionId);
  if(errLiq){ console.error("Error actualizando quien_pago/pagado:", errLiq); await mostrarAviso("No se pudo guardar. Revisá la consola para más detalle."); }
}

document.getElementById("buscar-conciliacion-pagos-repartidores").addEventListener("input", (e)=>{
  stateConciliacion.busqueda = e.target.value.trim().toLowerCase();
  renderConciliacionPagos();
});

document.getElementById("tabla-conciliacion-pagos-repartidores").addEventListener("change", async (e)=>{
  const t = e.target;
  const ctx = filaDesdeEvento(t);
  if(!ctx || !ctx.fila) return;
  const { fila } = ctx;
  if(t.classList.contains("conc-monto")){
    fila[`monto_${t.dataset.slot}`] = t.value === "" ? null : Number(t.value);
  } else if(t.classList.contains("conc-pagado")){
    fila.pagado = t.checked;
    if(!fila.pagado) fila.fecha_pago = "";
    renderConciliacionPagos();
    await guardarConciliacionFila(fila);
    return;
  } else if(t.classList.contains("conc-fecha-pago")){
    fila.fecha_pago = t.value || "";
  } else {
    return;
  }
  renderConciliacionPagos();
  await guardarConciliacionFila(fila);
});

document.getElementById("btn-actualizar-datos-pago-conciliacion").addEventListener("click", async ()=>{
  const btn = document.getElementById("btn-actualizar-datos-pago-conciliacion");
  btn.disabled = true;
  try { await buscarConciliacionPagos(); }
  finally { btn.disabled = false; }
});

document.getElementById("btn-generar-excels-tienda").addEventListener("click", async ()=>{
  if(typeof XLSX === "undefined"){ await mostrarAviso("No se pudo cargar la librería para armar el Excel. Probá recargar la página."); return; }
  if(typeof JSZip === "undefined"){ await mostrarAviso("No se pudo cargar la librería para armar el .zip. Probá recargar la página."); return; }
  if(!stateConciliacion.filas.length){ await mostrarAviso("No hay repartidores listados en este período."); return; }

  const porTienda = {};
  stateConciliacion.filas.forEach(f => {
    [[f.cliente_1, f.monto_1], [f.cliente_2, f.monto_2], [f.cliente_3, f.monto_3]].forEach(([cliente, monto])=>{
      if(!cliente || !monto) return;
      if(!porTienda[cliente]) porTienda[cliente] = [];
      porTienda[cliente].push([tituloTexto(f.repartidor), f.cuit || "", f.alias_pago || "", f.cbu || "", Number(monto)]);
    });
  });

  const tiendas = Object.keys(porTienda);
  if(!tiendas.length){ await mostrarAviso("Todavía no hay ningún Cliente/Monto cargado en este período."); return; }

  const p = periodoDesde(stateConciliacion.fechaReferencia);
  const rango = `${p.inicio} a ${p.fin}`;
  const btn = document.getElementById("btn-generar-excels-tienda");
  btn.disabled = true;
  try {
    const zip = new JSZip();
    tiendas.forEach(tienda => {
      const filasHoja = [["Repartidor", "CUIT", "Alias", "CBU", "Monto a Transferir"], ...porTienda[tienda]];
      const ws = XLSX.utils.aoa_to_sheet(filasHoja);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Pagos");
      const buffer = XLSX.write(wb, { bookType: "xlsx", type: "array" });
      zip.file(`Pagos_${tienda}_${rango}.xlsx`, buffer);
    });
    const zipBlob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Pagos semana ${rango}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } finally {
    btn.disabled = false;
  }
});
