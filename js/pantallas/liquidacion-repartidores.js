// Liquidación Repartidores (pedido 2026-12-26, rediseño 2026-12-28 para
// quedar igual a Liquidación Clientes): motor semanal (lunes a domingo),
// grilla de repartidores + pantalla de detalle APARTE (mismo patrón que
// detalle-liquidacion-cliente, con el botón "Volver" global del header --
// no un botón propio) con resumen por cordón, detalle itemizado con
// Dirección/Localidad/Zona/Tamaño, corrección de envío (misma RPC que usa
// Clientes) y descarga de PDF -- individual o masivo para toda la semana.
import { sb } from "../core/supabase.js";
import { formatearFecha, formatearFechaHora, formatearMoneda, tituloTexto } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico, agregarOpcionesCombo } from "../ui/combos.js";
import { fechaART, lunesDeSemana } from "../core/fechas.js";
import { navegarA } from "../core/navegacion.js";
import { abmCordones, abmTamanosPaquete } from "../admin/abm-simple.js";
import { abrirModalAbm } from "../ui/modal-abm.js";
import {
  agruparFilasResumen, renderResumenLiquidacion, colorZona,
  dibujarTablaResumen, asegurarSeccionEntera, estimarAltoTabla,
  dibujarChip, dibujarIconoCalendario, CHIP_BASE, PDF_PT_NOMBRE_CLIENTE,
  PDF_DORADO, PDF_NEGRO, PDF_BLANCO, PDF_GRIS_FILA, PDF_GRIS_LINEA, PDF_GRIS_TEXTO,
  PDF_PT_TITULO_SECCION, PDF_PT_ETIQUETA, PDF_PT_TABLA_CUERPO, PDF_PT_TABLA_HEAD, MIN_ALTO_FILA, MIN_ALTO_FILA_HEAD,
  mapConLimite,
} from "../ui/liquidacion-vista.js";

function sumarDias(fechaStr, n){
  const d = new Date(fechaStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function periodoDesde(fechaReferencia){
  const inicio = lunesDeSemana(fechaReferencia);
  return { inicio, fin: sumarDias(inicio, 6) };
}
function fechaReferenciaDefault(){
  // Semana pasada (la actual todavía no cerró) -- mismo criterio que Clientes.
  return sumarDias(lunesDeSemana(fechaART(0)), -7);
}

// ===================== Grilla principal =====================

const stateLiqRep = { fechaReferencia: null, busqueda: "", filtroEstado: "", filas: [] };

function labelEstadoLiqRep(estado){
  if(estado === "generada") return { texto: "Generada", clase: "verde" };
  if(estado === "borrador") return { texto: "Borrador", clase: "azul" };
  return { texto: "Pendiente", clase: "amarillo" };
}

async function repoblarComboPeriodoLiqRep(){
  const wrap = document.getElementById("combo-liquidacion-rep-periodo-wrap");
  const actual = stateLiqRep.fechaReferencia;
  const enCurso = lunesDeSemana(fechaART(0));

  const { data, error } = await sb.from("liquidaciones_repartidores").select("fecha_inicio");
  if(error) console.error("Error cargando períodos con liquidación de repartidores:", error);

  const fechas = new Set((data || []).map(r => r.fecha_inicio));
  fechas.add(enCurso);
  fechas.add(actual);
  const opciones = [...fechas].sort((a, b) => b.localeCompare(a)).map(fecha => {
    const p = periodoDesde(fecha);
    const texto = `${formatearFecha(p.inicio)} a ${formatearFecha(p.fin)}`;
    return { valor: fecha, texto: fecha === enCurso ? `${texto} (en curso)` : texto };
  });

  const pActual = periodoDesde(actual);
  const textoActual = `${formatearFecha(pActual.inicio)} a ${formatearFecha(pActual.fin)}`;
  wrap.innerHTML = `
    <div class="combo-filtro" id="combo-liquidacion-rep-periodo">
      <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">${textoActual}</button>
      <ul class="combo-filtro-lista" role="listbox" hidden>
        ${opciones.map(o => `<li data-valor="${o.valor}" ${o.valor === actual ? 'aria-selected="true"' : ""}>${o.texto}</li>`).join("")}
      </ul>
    </div>
  `;
  crearComboGenerico("combo-liquidacion-rep-periodo", (valor)=>{
    stateLiqRep.fechaReferencia = valor;
    buscarLiquidacionRepartidores();
  });
}

async function prepararLiquidacionRepartidores(){
  if(!stateLiqRep.fechaReferencia) stateLiqRep.fechaReferencia = fechaReferenciaDefault();
  await Promise.all([abmCordones.cargar(), abmTamanosPaquete.cargar()]);
  await Promise.all([repoblarComboPeriodoLiqRep(), buscarLiquidacionRepartidores()]);
}

async function buscarLiquidacionRepartidores(){
  document.getElementById("tabla-liquidacion-repartidores").innerHTML = `<tr><td colspan="6" class="sin-datos">Cargando…</td></tr>`;
  const p = periodoDesde(stateLiqRep.fechaReferencia);
  const [
    { data: roster, error: errRoster },
    { data: liquidaciones, error: errLiq },
    { data: resumen, error: errResumen },
  ] = await Promise.all([
    sb.from("choferes_roster").select("id,nombre,tipo_vehiculo").eq("activo", true),
    sb.from("liquidaciones_repartidores").select("*").eq("fecha_inicio", p.inicio).eq("fecha_fin", p.fin),
    sb.rpc("resumen_liquidacion_repartidores", { p_fecha_inicio: p.inicio, p_fecha_fin: p.fin }),
  ]);
  if(errRoster){ console.error("Error cargando repartidores:", errRoster); return; }
  if(errLiq){ console.error("Error cargando liquidaciones del período:", errLiq); return; }
  if(errResumen){ console.error("Error cargando resumen de liquidación:", errResumen); return; }

  const liquidacionesPorChofer = {};
  (liquidaciones || []).forEach(l => { liquidacionesPorChofer[l.chofer_id] = l; });
  const resumenPorChofer = {};
  (resumen || []).forEach(r => { resumenPorChofer[r.chofer_id] = r; });

  stateLiqRep.filas = (roster || [])
    .map(ch => {
      const registro = liquidacionesPorChofer[ch.id] || null;
      const r = resumenPorChofer[ch.id];
      const esGenerada = registro && registro.estado === "generada";
      const cantidadEnvios = esGenerada ? registro.cantidad_envios : (r ? Number(r.cantidad_envios) : 0);
      const tieneActividad = cantidadEnvios > 0 || (r && (Number(r.cantidad_colectas) > 0 || Number(r.monto_adicional) || Number(r.monto_descuento)));
      return {
        chofer_id: ch.id, repartidor: ch.nombre, tipo_vehiculo: ch.tipo_vehiculo,
        cantidadEnvios,
        monto: esGenerada ? registro.monto_a_pagar : (r ? Number(r.monto_total) : 0),
        estado: registro ? registro.estado : "pendiente",
        ultimaActualizacion: registro ? (registro.generado_en || registro.creado_en) : null,
        registro, tieneActividad,
      };
    })
    // Un repartidor sin liquidación y sin ninguna actividad en el período no
    // tiene nada para liquidar -- no debe listarse (mismo criterio que Clientes).
    .filter(f => f.registro || f.tieneActividad);
  renderLiquidacionRepartidores();
}

function renderLiquidacionRepartidores(){
  const tbody = document.getElementById("tabla-liquidacion-repartidores");
  // Pedido 2026-12-30: total de repartidores de la semana en pantalla, sin
  // descontar por búsqueda/filtro -- son los que tienen liquidación o
  // actividad en el período, no los que matchean el buscador en este momento.
  const totalEl = document.getElementById("total-liquidacion-repartidores");
  const total = stateLiqRep.filas.length;
  totalEl.textContent = total ? `${total} repartidor${total === 1 ? "" : "es"}` : "";
  const busqueda = stateLiqRep.busqueda || "";
  const filas = stateLiqRep.filas.filter(f => {
    if(busqueda && !f.repartidor.toLowerCase().includes(busqueda)) return false;
    if(stateLiqRep.filtroEstado && f.estado !== stateLiqRep.filtroEstado) return false;
    return true;
  });
  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="6" class="sin-datos">${stateLiqRep.filas.length ? "Sin resultados para la búsqueda/filtro." : "Sin repartidores con actividad en este período."}</td></tr>`;
    return;
  }
  tbody.innerHTML = filas.map(f => {
    const estado = labelEstadoLiqRep(f.estado);
    const acciones = f.estado === "generada"
      ? `<button type="button" class="btn-icono-chico" data-id="${f.chofer_id}" data-accion="ver" title="Ver"><i data-lucide="eye"></i></button>`
      : `
        <button type="button" class="btn-icono-chico editar" data-id="${f.chofer_id}" data-accion="editar" title="Ver / editar"><i data-lucide="pencil"></i></button>
        <button type="button" class="btn-icono-chico" data-id="${f.chofer_id}" data-accion="liquidar" title="Liquidar"><i data-lucide="check-check"></i></button>
      `;
    return `
      <tr>
        <td>${tituloTexto(f.repartidor)}</td>
        <td>${f.cantidadEnvios}</td>
        <td>${formatearMoneda(f.monto)}</td>
        <td><span class="badge-zona-detalle ${estado.clase}">${estado.texto}</span></td>
        <td>${f.ultimaActualizacion ? formatearFechaHora(f.ultimaActualizacion) : "—"}</td>
        <td class="col-opciones"><span class="opciones-fila">${acciones}</span></td>
      </tr>
    `;
  }).join("");
  lucide.createIcons();
}

crearPopoverGenerico("popover-filtros-liquidacion-repartidores");
crearComboGenerico("combo-estado-liquidacion-repartidores", (valor)=>{
  stateLiqRep.filtroEstado = valor;
  renderLiquidacionRepartidores();
});
document.getElementById("buscar-liquidacion-repartidores").addEventListener("input", (e)=>{
  stateLiqRep.busqueda = e.target.value.toLowerCase();
  renderLiquidacionRepartidores();
});

document.getElementById("tabla-liquidacion-repartidores").addEventListener("click", async (e)=>{
  const btn = e.target.closest("[data-accion]");
  if(!btn) return;
  const accion = btn.dataset.accion;
  const id = Number(btn.dataset.id);
  const fila = stateLiqRep.filas.find(f => f.chofer_id === id);
  if(!fila) return;

  if(accion === "liquidar"){
    if(!(await mostrarConfirmacion("¿Confirmar esta liquidación? No se puede deshacer."))) return;
    const ok = await generarLiquidacionRepartidor(fila);
    if(ok) buscarLiquidacionRepartidores();
    return;
  }

  await abrirDetalleLiquidacionRepartidor(fila);
});

// ===================== Masivo: liquidar todos + PDF de todos =====================

document.getElementById("btn-liquidar-masivo-repartidores").addEventListener("click", async ()=>{
  const pendientes = stateLiqRep.filas.filter(f => f.estado !== "generada");
  if(!pendientes.length){ await mostrarAviso("No hay repartidores pendientes de liquidar en este período."); return; }
  if(!(await mostrarConfirmacion(`¿Confirmar la liquidación de los ${pendientes.length} repartidores pendientes de este período? No se puede deshacer.`))) return;
  const btn = document.getElementById("btn-liquidar-masivo-repartidores");
  btn.disabled = true;
  try {
    let ok = 0;
    for(const fila of pendientes){
      if(await generarLiquidacionRepartidor(fila)) ok++;
    }
    await buscarLiquidacionRepartidores();
    await mostrarAviso(`Liquidados ${ok} de ${pendientes.length} repartidores.`);
  } catch(err){
    console.error("Error en la liquidación masiva:", err);
    await mostrarAviso("No se pudo completar la liquidación masiva. Revisá la consola para más detalle.");
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-pdf-masivo-repartidores").addEventListener("click", async ()=>{
  if(!stateLiqRep.filas.length){ await mostrarAviso("No hay repartidores listados en este período."); return; }
  if(typeof JSZip === "undefined"){ await mostrarAviso("No se pudo cargar la librería para armar el .zip. Probá recargar la página."); return; }
  const btn = document.getElementById("btn-pdf-masivo-repartidores");
  const modal = document.getElementById("modal-progreso-pdf-repartidores");
  const texto = document.getElementById("modal-progreso-pdf-repartidores-texto");
  const fill = document.getElementById("modal-progreso-pdf-repartidores-fill");
  const total = stateLiqRep.filas.length;
  const actualizar = (etapa, hecho, totalEtapa)=>{
    texto.textContent = `${etapa} ${hecho}/${totalEtapa}…`;
    // La búsqueda de datos es la primera mitad de la barra, el armado del
    // PDF la segunda -- así la barra avanza de punta a punta en vez de
    // reiniciarse a la mitad cuando empieza la segunda etapa.
    const base = etapa === "Buscando datos" ? 0 : 50;
    fill.style.width = `${base + Math.round((hecho / totalEtapa) * 50)}%`;
  };
  btn.disabled = true;
  fill.style.width = "0%";
  modal.hidden = false;
  try {
    await generarPdfMasivoRepartidores(stateLiqRep.filas, periodoDesde(stateLiqRep.fechaReferencia),
      (hecho, totalEtapa)=>actualizar("Buscando datos", hecho, totalEtapa || total),
      (hecho, totalEtapa)=>actualizar("Generando PDF", hecho, totalEtapa || total),
    );
  } catch(err){
    console.error("Error generando los PDF masivos:", err);
    await mostrarAviso("No se pudieron generar los PDF. Revisá la consola para más detalle.");
  } finally {
    btn.disabled = false;
    modal.hidden = true;
  }
});

// ===================== Cálculo / congelado =====================

async function obtenerPreciosChofer(choferId){
  const { data: precios, error: e1 } = await sb.from("precios_repartidor").select("id").eq("chofer_id", choferId).eq("activo", true).maybeSingle();
  if(e1 || !precios) return {};
  const { data: items, error: e2 } = await sb.from("precios_repartidor_envio").select("tamano_paquete_id,cordon_id,precio").eq("precios_repartidor_id", precios.id);
  if(e2) return {};
  const mapa = {};
  (items || []).forEach(it => { mapa[`${it.tamano_paquete_id}_${it.cordon_id}`] = Number(it.precio) || 0; });
  return mapa;
}

async function generarLiquidacionRepartidor(chofer){
  const p = periodoDesde(stateLiqRep.fechaReferencia);
  const [{ data: filasResumen, error: errResumen }, { data: filasDetalle, error: errDetalle }] = await Promise.all([
    sb.rpc("resumen_matriz_liquidacion_repartidor", { p_chofer_id: chofer.chofer_id, p_fecha_inicio: p.inicio, p_fecha_fin: p.fin }),
    sb.rpc("detalle_liquidacion_repartidor", { p_chofer_id: chofer.chofer_id, p_fecha_inicio: p.inicio, p_fecha_fin: p.fin }),
  ]);
  if(errResumen || errDetalle){ console.error(errResumen || errDetalle); await mostrarAviso(`No se pudo calcular la liquidación de ${tituloTexto(chofer.repartidor)}.`); return false; }
  const t = totalesDesdeMatriz(filasResumen || []);

  const { data: liq, error: errUpsert } = await sb.from("liquidaciones_repartidores").upsert({
    chofer_id: chofer.chofer_id, fecha_inicio: p.inicio, fecha_fin: p.fin, estado: "generada",
    total_envios: t.total_envios, cantidad_envios: t.cantidad_envios,
    total_colectas: t.total_colectas, cantidad_colectas: t.cantidad_colectas,
    total_adicional: t.total_adicional, cantidad_adicional: t.cantidad_adicional,
    total_descuento: t.total_descuento, cantidad_descuento: t.cantidad_descuento,
    monto_a_pagar: t.monto_a_pagar, generado_en: new Date().toISOString(),
  }, { onConflict: "chofer_id,fecha_inicio,fecha_fin" }).select().single();
  if(errUpsert){ console.error("Error generando la liquidación:", errUpsert); await mostrarAviso(`No se pudo generar la liquidación de ${tituloTexto(chofer.repartidor)}.`); return false; }

  // Snapshot congelado -- se borra lo anterior (si lo hubiera, ej. al
  // regenerar sobre un borrador) antes de volver a insertar.
  await sb.from("liquidacion_repartidor_detalle").delete().eq("liquidacion_repartidor_id", liq.id);
  await sb.from("liquidacion_repartidor_detalle_envio").delete().eq("liquidacion_repartidor_id", liq.id);

  const resumenFilas = (filasResumen || []).map(f => ({
    liquidacion_repartidor_id: liq.id, chofer_id: chofer.chofer_id,
    grupo: f.grupo, item: f.item, cantidad: f.cantidad, precio: f.precio, monto: f.monto, orden: f.orden,
  }));
  if(resumenFilas.length) await sb.from("liquidacion_repartidor_detalle").insert(resumenFilas);

  const itemsFilas = (filasDetalle || []).map(f => ({
    liquidacion_repartidor_id: liq.id, chofer_id: chofer.chofer_id, tipo: f.tipo, fecha: f.fecha,
    direccion: f.direccion, localidad: f.localidad, zona: f.zona, tamano: f.tamano, monto: f.monto, id_interno: f.id_interno,
  }));
  if(itemsFilas.length) await sb.from("liquidacion_repartidor_detalle_envio").insert(itemsFilas);
  return true;
}

// Deriva los totales (incluido el monto a pagar) de las MISMAS filas que
// se ven en pantalla -- igual criterio que liquidacion-clientes.js
// (totalesDesdeMatriz) para que header y tarjetas nunca puedan divergir.
function totalesDesdeMatriz(filasResumen){
  const porItem = (nombre) => (filasResumen || []).find(f => f.grupo === "Extras" && f.item === nombre) || { cantidad: 0, monto: 0 };
  const colectas = porItem("Colectas");
  const adicionales = porItem("Adicionales");
  const descuentos = porItem("Descuentos");
  const filasEnvios = (filasResumen || []).filter(f => f.grupo !== "Extras");
  const total_envios = filasEnvios.reduce((acc, f) => acc + (Number(f.monto) || 0), 0);
  const cantidad_envios = filasEnvios.reduce((acc, f) => acc + (Number(f.cantidad) || 0), 0);
  const total_colectas = Number(colectas.monto) || 0;
  const total_adicional = Number(adicionales.monto) || 0;
  const total_descuento = -Math.abs(Number(descuentos.monto) || 0);
  return {
    total_envios, cantidad_envios,
    total_colectas, cantidad_colectas: Number(colectas.cantidad) || 0,
    total_adicional, cantidad_adicional: Number(adicionales.cantidad) || 0,
    total_descuento, cantidad_descuento: Number(descuentos.cantidad) || 0,
    monto_a_pagar: total_envios + total_colectas + total_adicional + total_descuento,
  };
}

// ===================== Pantalla de detalle =====================

let vistaLiqRepMontada = false;
let liquidacionRepartidorAbriendo = null;
const estadoDetalleLiqRep = { filas: [], filtradas: [], busqueda: "", zona: "", tamano: "", tipo: "", pagina: 0, tamanoPagina: 25 };

function aplicarFiltrosDetalleLiqRep(){
  const b = (estadoDetalleLiqRep.busqueda || "").toLowerCase();
  estadoDetalleLiqRep.filtradas = estadoDetalleLiqRep.filas.filter(f => {
    if(b){
      const texto = `${f.direccion || ""} ${f.localidad || ""}`.toLowerCase();
      if(!texto.includes(b)) return false;
    }
    if(estadoDetalleLiqRep.zona && f.zona !== estadoDetalleLiqRep.zona) return false;
    if(estadoDetalleLiqRep.tamano && f.tamano !== estadoDetalleLiqRep.tamano) return false;
    if(estadoDetalleLiqRep.tipo && f.tipo !== estadoDetalleLiqRep.tipo) return false;
    return true;
  });
  estadoDetalleLiqRep.pagina = 0;
}

function puedeEditarFilaLiqRep(f){
  return !liquidacionRepartidorAbriendo.soloLectura && f.tipo === "Envío";
}

function renderDetalleLiqRep(){
  const tbody = document.getElementById("liq-rep-tabla-detalle");
  const total = estadoDetalleLiqRep.filtradas.length;
  const tam = estadoDetalleLiqRep.tamanoPagina;
  const totalPaginas = Math.max(1, Math.ceil(total / tam));
  estadoDetalleLiqRep.pagina = Math.min(estadoDetalleLiqRep.pagina, totalPaginas - 1);
  const desde = estadoDetalleLiqRep.pagina * tam;
  const pagina = estadoDetalleLiqRep.filtradas.slice(desde, desde + tam);
  // Mismo catálogo y orden (Cordones) que usa Liquidación Clientes --
  // nunca el orden de aparición en los datos, así CABA/GBA1/etc. quedan
  // siempre con el mismo color en las dos pantallas.
  const ordenZonas = abmCordones.obtenerActivosConId().map(c => c.texto);
  tbody.innerHTML = !pagina.length
    ? `<tr><td colspan="8" class="sin-datos">${total ? "Sin resultados para el filtro." : "Sin envíos, colectas ni extras en este período."}</td></tr>`
    : pagina.map(f => `
      <tr>
        <td>${formatearFecha(f.fecha)}</td>
        <td>${f.tipo}</td>
        <td>${tituloTexto(f.direccion) || "—"}</td>
        <td>${tituloTexto(f.localidad) || "—"}</td>
        <td>${f.zona ? `<span class="badge-zona-detalle ${colorZona(f.zona, ordenZonas)}">${f.zona}</span>` : "—"}</td>
        <td>${f.tamano || "—"}</td>
        <td class="col-num${Number(f.monto) < 0 ? " monto-negativo" : ""}">${formatearMoneda(f.monto)}</td>
        <td class="col-num">${puedeEditarFilaLiqRep(f) ? `<button type="button" class="btn-icono-chico editar" data-id-interno="${f.id_interno || ""}" title="Corregir cordón/tamaño"><i data-lucide="pencil"></i></button>` : ""}</td>
      </tr>
    `).join("");
  lucide.createIcons();
  const desdeFila = total ? desde + 1 : 0;
  const hastaFila = Math.min(total, desde + tam);
  document.getElementById("liq-rep-detalle-resumen").textContent =
    total ? `Mostrando ${desdeFila}–${hastaFila} de ${total} registros` : "Sin registros para este filtro.";
  document.getElementById("liq-rep-btn-detalle-anterior").disabled = estadoDetalleLiqRep.pagina <= 0;
  document.getElementById("liq-rep-btn-detalle-siguiente").disabled = estadoDetalleLiqRep.pagina >= totalPaginas - 1;
  const subtotalFiltrado = estadoDetalleLiqRep.filtradas.reduce((acc, f) => acc + (Number(f.monto) || 0), 0);
  document.getElementById("liq-rep-detalle-subtotal-filtrado").textContent = formatearMoneda(subtotalFiltrado);
}

function repoblarComboZonaTipoLiqRep(){
  const zonas = [...new Set(estadoDetalleLiqRep.filas.map(f => f.zona).filter(Boolean))];
  agregarOpcionesCombo("liq-rep-combo-zona", zonas.map(z => ({ valor: z, texto: z })));
  const tipos = [...new Set(estadoDetalleLiqRep.filas.map(f => f.tipo).filter(Boolean))];
  document.getElementById("liq-rep-combo-tipo").outerHTML = `
    <div class="combo-filtro" id="liq-rep-combo-tipo">
      <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Tipo: Todos</button>
      <ul class="combo-filtro-lista" role="listbox" hidden>
        <li data-valor="" aria-selected="true">Todos</li>
        ${tipos.map(t => `<li data-valor="${t}">${t}</li>`).join("")}
      </ul>
    </div>
  `;
  crearComboGenerico("liq-rep-combo-tipo", (valor)=>{ estadoDetalleLiqRep.tipo = valor; aplicarFiltrosDetalleLiqRep(); renderDetalleLiqRep(); });
}

function cargarFilasDetalleLiqRep(filas){
  estadoDetalleLiqRep.filas = filas || [];
  estadoDetalleLiqRep.busqueda = ""; estadoDetalleLiqRep.zona = ""; estadoDetalleLiqRep.tamano = ""; estadoDetalleLiqRep.tipo = "";
  document.getElementById("liq-rep-detalle-buscar").value = "";
  repoblarComboZonaTipoLiqRep();
  aplicarFiltrosDetalleLiqRep();
  renderDetalleLiqRep();
}

async function abrirModalCorregirEnvioRepartidor(fila){
  if(!fila.id_interno) return;
  const cordonActual = abmCordones.obtenerActivosConId().find(c => c.texto === fila.zona);
  abrirModalAbm("Corregir envío", [
    { clave: "cordon_id", label: "Cordón", tipo: "select", opciones: abmCordones.obtenerActivosConId() },
    { clave: "tamano", label: "Tamaño", tipo: "select", opciones: abmTamanosPaquete.obtenerActivos() },
  ], {
    cordon_id: cordonActual ? cordonActual.valor : "",
    tamano: fila.tamano || "",
  }, async (vals)=>{
    const { error } = await sb.rpc("corregir_cordon_tamano_envio", {
      p_id_interno: fila.id_interno,
      p_cordon_id: vals.cordon_id ? Number(vals.cordon_id) : null,
      p_tamano: vals.tamano || null,
    });
    if(error){ console.error("Error corrigiendo envío:", error); await mostrarAviso("No se pudo corregir el envío."); return false; }
    await cargarResumenYDetalleLiqRep();
  });
  const cont = document.getElementById("modal-abm-campos");
  cont.insertAdjacentHTML("afterbegin", `
    <div class="campo-span-completo" style="margin-bottom:14px; padding:10px 12px; background:var(--fondo); border-radius:8px; font-size:13px; line-height:1.5;">
      <div><strong>${tituloTexto(fila.direccion) || "Sin dirección"}</strong>${fila.localidad ? ` · ${tituloTexto(fila.localidad)}` : ""}</div>
      <div class="texto-muted">${formatearFecha(fila.fecha)}</div>
    </div>
  `);
}

function montarVistaDetalleLiqRep(){
  if(vistaLiqRepMontada) return;
  vistaLiqRepMontada = true;
  document.getElementById("vista-detalle-liquidacion-repartidor").innerHTML = `
    <div class="card">
      <div class="liquidacion-header-unificado">
        <div class="liquidacion-header-datos">
          <div class="liquidacion-header-titulo-fila">
            <h2 id="liq-rep-nombre"></h2>
            <span class="liq-chip liq-chip-gris" id="liq-rep-chip-vehiculo"></span>
            <span id="liq-rep-estado"></span>
          </div>
          <div class="liquidacion-header-fechas">
            <i data-lucide="calendar"></i>
            <span>Fecha inicio: <strong id="liq-rep-fecha-inicio"></strong></span>
            <span class="liquidacion-header-fechas-sep">|</span>
            <span>Fecha fin: <strong id="liq-rep-fecha-fin"></strong></span>
          </div>
        </div>
        <div class="liquidacion-header-resumen">
          <div class="liquidacion-header-resumen-total">
            <div class="liquidacion-header-resumen-dato">
              <span class="liquidacion-header-resumen-dato-icono"><i data-lucide="package"></i></span>
              <span class="liquidacion-header-resumen-dato-texto">
                <span class="liquidacion-header-resumen-label">Total envíos</span>
                <span class="liquidacion-header-resumen-valor" id="liq-rep-total-envios">—</span>
              </span>
            </div>
            <div class="liquidacion-header-resumen-dato liquidacion-header-resumen-destacado">
              <span class="liquidacion-header-resumen-dato-icono"><i data-lucide="circle-dollar-sign"></i></span>
              <span class="liquidacion-header-resumen-dato-texto">
                <span class="liquidacion-header-resumen-label">Monto total a pagar</span>
                <span class="liquidacion-header-resumen-valor" id="liq-rep-monto-a-pagar">—</span>
              </span>
            </div>
          </div>
          <button type="button" class="btn-icono btn-icono-dorado" id="liq-rep-btn-confirmar" data-tip="Confirmar liquidación" hidden><i data-lucide="check-check"></i></button>
          <button type="button" class="btn-icono btn-icono-dorado" id="liq-rep-btn-pdf" data-tip="Descargar PDF"><i data-lucide="download"></i></button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="liq-resumen-section-header">
        <span class="liq-resumen-section-titulo">Resumen por cordón y extras</span>
      </div>
      <div class="tarjetas-resumen-liquidacion-wrap">
        <div class="tarjetas-resumen-liquidacion-fila" id="liq-rep-tarjetas"></div>
      </div>
    </div>

    <div class="card">
      <div class="liq-detalle-header">
        <span class="liq-detalle-titulo">Detalle de liquidación</span>
        <div class="liq-detalle-subtotal-filtrado">Subtotal filtrado: <strong id="liq-rep-detalle-subtotal-filtrado"></strong></div>
      </div>
      <div id="liq-rep-bloque-pagado" style="display:flex; align-items:center; gap:10px; margin-bottom:10px;" hidden>
        <label class="modal-abm-check"><input type="checkbox" id="liq-rep-input-pagado" /> <span class="label-con-icono"><i data-lucide="check-circle-2"></i>Pagado</span></label>
        <input type="date" class="cel-input" id="liq-rep-input-fecha-pago" style="width:150px;" />
        <input type="text" class="cel-input" id="liq-rep-input-quien-pago" placeholder="Quién pagó" style="width:170px;" />
        <button type="button" class="btn-primario" id="liq-rep-btn-guardar-pago">Guardar</button>
      </div>
      <div class="buscar-mas-filtrar" style="margin-bottom:10px;">
        <input id="liq-rep-detalle-buscar" class="buscador" placeholder="Buscar por dirección o localidad…" />
        <div class="combo-filtro" id="liq-rep-popover-filtros-detalle">
          <button type="button" class="btn-filtrar" aria-haspopup="true" aria-expanded="false">
            <i data-lucide="sliders-horizontal"></i>Filtrar
          </button>
          <div class="panel-filtros-ruta" hidden>
            <div class="panel-filtros-ruta-campo">Tipo
              <div class="combo-filtro" id="liq-rep-combo-tipo">
                <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Tipo: Todos</button>
                <ul class="combo-filtro-lista" role="listbox" hidden><li data-valor="" aria-selected="true">Todos</li></ul>
              </div>
            </div>
            <div class="panel-filtros-ruta-campo">Zona
              <div class="combo-filtro" id="liq-rep-combo-zona">
                <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Zona</button>
                <ul class="combo-filtro-lista" role="listbox" hidden><li data-valor="" aria-selected="true">Todas</li></ul>
              </div>
            </div>
            <div class="panel-filtros-ruta-campo">Tamaño
              <div class="combo-filtro" id="liq-rep-combo-tamano">
                <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Tamaño</button>
                <ul class="combo-filtro-lista" role="listbox" hidden>
                  <li data-valor="" aria-selected="true">Todos</li>
                  ${abmTamanosPaquete.obtenerActivos().map(t => `<li data-valor="${t}">${t}</li>`).join("")}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="tabla-scroll">
        <table class="tabla-detalle-liquidacion">
          <thead><tr><th>Fecha</th><th>Tipo</th><th>Dirección / Detalle</th><th>Localidad</th><th>Zona</th><th>Tamaño</th><th class="col-num">Monto</th><th class="col-num">Opciones</th></tr></thead>
          <tbody id="liq-rep-tabla-detalle"></tbody>
        </table>
      </div>
      <div class="paginacion-envios-listado">
        <span id="liq-rep-detalle-resumen" class="texto-muted"></span>
        <div class="paginacion-controles">
          <div class="combo-filtro" id="liq-rep-combo-pagina">
            <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">25 / pág.</button>
            <ul class="combo-filtro-lista" role="listbox" hidden>
              <li data-valor="25" aria-selected="true">25 / pág.</li>
              <li data-valor="50">50 / pág.</li>
              <li data-valor="100">100 / pág.</li>
            </ul>
          </div>
          <button type="button" class="btn-icono" id="liq-rep-btn-detalle-anterior"><i data-lucide="chevron-left"></i></button>
          <button type="button" class="btn-icono" id="liq-rep-btn-detalle-siguiente"><i data-lucide="chevron-right"></i></button>
        </div>
      </div>
    </div>
  `;
  crearPopoverGenerico("liq-rep-popover-filtros-detalle");
  crearComboGenerico("liq-rep-combo-zona", (valor)=>{ estadoDetalleLiqRep.zona = valor; aplicarFiltrosDetalleLiqRep(); renderDetalleLiqRep(); });
  crearComboGenerico("liq-rep-combo-tamano", (valor)=>{ estadoDetalleLiqRep.tamano = valor; aplicarFiltrosDetalleLiqRep(); renderDetalleLiqRep(); });
  crearComboGenerico("liq-rep-combo-tipo", (valor)=>{ estadoDetalleLiqRep.tipo = valor; aplicarFiltrosDetalleLiqRep(); renderDetalleLiqRep(); });
  crearComboGenerico("liq-rep-combo-pagina", (valor)=>{ estadoDetalleLiqRep.tamanoPagina = Number(valor) || 25; estadoDetalleLiqRep.pagina = 0; renderDetalleLiqRep(); });
  let debounce = null;
  document.getElementById("liq-rep-detalle-buscar").addEventListener("input", (e)=>{
    estadoDetalleLiqRep.busqueda = e.target.value.trim();
    clearTimeout(debounce);
    debounce = setTimeout(()=>{ aplicarFiltrosDetalleLiqRep(); renderDetalleLiqRep(); }, 300);
  });
  document.getElementById("liq-rep-btn-detalle-anterior").addEventListener("click", ()=>{
    if(estadoDetalleLiqRep.pagina <= 0) return; estadoDetalleLiqRep.pagina--; renderDetalleLiqRep();
  });
  document.getElementById("liq-rep-btn-detalle-siguiente").addEventListener("click", ()=>{
    const totalPaginas = Math.max(1, Math.ceil(estadoDetalleLiqRep.filtradas.length / estadoDetalleLiqRep.tamanoPagina));
    if(estadoDetalleLiqRep.pagina >= totalPaginas - 1) return; estadoDetalleLiqRep.pagina++; renderDetalleLiqRep();
  });
  document.getElementById("liq-rep-tabla-detalle").addEventListener("click", (e)=>{
    const btn = e.target.closest(".btn-icono-chico.editar");
    if(!btn || btn.disabled) return;
    const idInterno = btn.dataset.idInterno;
    const fila = estadoDetalleLiqRep.filas.find(f => f.id_interno === idInterno);
    if(fila) abrirModalCorregirEnvioRepartidor(fila);
  });
  document.getElementById("liq-rep-btn-confirmar").addEventListener("click", async ()=>{
    const chofer = liquidacionRepartidorAbriendo;
    if(!chofer) return;
    if(!(await mostrarConfirmacion("¿Confirmar esta liquidación? No se puede deshacer."))) return;
    const btn = document.getElementById("liq-rep-btn-confirmar");
    btn.disabled = true;
    const ok = await generarLiquidacionRepartidor(chofer);
    btn.disabled = false;
    if(!ok) return;
    navegarA("liquidacion-repartidores");
    buscarLiquidacionRepartidores();
  });
  document.getElementById("liq-rep-btn-pdf").addEventListener("click", ()=> descargarPdfLiquidacionRepartidorActual());
  document.getElementById("liq-rep-btn-guardar-pago").addEventListener("click", async ()=>{
    const chofer = liquidacionRepartidorAbriendo;
    if(!chofer || !chofer.registro) return;
    const pagado = document.getElementById("liq-rep-input-pagado").checked;
    const fechaPago = document.getElementById("liq-rep-input-fecha-pago").value || null;
    const quienPago = document.getElementById("liq-rep-input-quien-pago").value || null;
    const { error } = await sb.from("liquidaciones_repartidores").update({ pagado, fecha_pago: fechaPago, quien_pago: quienPago }).eq("id", chofer.registro.id);
    if(error){ console.error("Error guardando el pago:", error); await mostrarAviso("No se pudo guardar."); return; }
    chofer.registro.pagado = pagado; chofer.registro.fecha_pago = fechaPago; chofer.registro.quien_pago = quienPago;
    await mostrarAviso("Guardado.");
  });
}

async function cargarResumenYDetalleLiqRep(){
  const chofer = liquidacionRepartidorAbriendo;
  const p = periodoDesde(stateLiqRep.fechaReferencia);
  if(chofer.registro && chofer.registro.estado === "generada"){
    const [{ data: filasResumen, error: e1 }, { data: filasDetalle, error: e2 }] = await Promise.all([
      sb.from("liquidacion_repartidor_detalle").select("grupo,item,cantidad,precio,monto,orden").eq("liquidacion_repartidor_id", chofer.registro.id).order("orden"),
      sb.from("liquidacion_repartidor_detalle_envio").select("tipo,fecha,direccion,localidad,zona,tamano,monto,id_interno").eq("liquidacion_repartidor_id", chofer.registro.id).order("fecha"),
    ]);
    if(e1) console.error("Error cargando resumen congelado:", e1);
    if(e2) console.error("Error cargando detalle congelado:", e2);
    chofer.filasResumen = filasResumen || [];
    chofer.filasDetalle = filasDetalle || [];
  } else {
    const [{ data: filasResumen, error: e1 }, { data: filasDetalle, error: e2 }] = await Promise.all([
      sb.rpc("resumen_matriz_liquidacion_repartidor", { p_chofer_id: chofer.chofer_id, p_fecha_inicio: p.inicio, p_fecha_fin: p.fin }),
      sb.rpc("detalle_liquidacion_repartidor", { p_chofer_id: chofer.chofer_id, p_fecha_inicio: p.inicio, p_fecha_fin: p.fin }),
    ]);
    if(e1) console.error("Error cargando resumen:", e1);
    if(e2) console.error("Error cargando detalle:", e2);
    chofer.filasResumen = filasResumen || [];
    chofer.filasDetalle = filasDetalle || [];
  }
  renderResumenLiquidacion("liq-rep", chofer.filasResumen);
  const t = (chofer.registro && chofer.registro.estado === "generada") ? chofer.registro : totalesDesdeMatriz(chofer.filasResumen);
  const cantidadTotalEnvios = (chofer.registro && chofer.registro.estado === "generada") ? chofer.registro.cantidad_envios : t.cantidad_envios;
  const montoAPagar = (chofer.registro && chofer.registro.estado === "generada") ? chofer.registro.monto_a_pagar : t.monto_a_pagar;
  document.getElementById("liq-rep-total-envios").textContent = cantidadTotalEnvios;
  document.getElementById("liq-rep-monto-a-pagar").textContent = formatearMoneda(montoAPagar);
  chofer.montoAPagarCalculado = montoAPagar;
  chofer.cantidadEnviosCalculada = cantidadTotalEnvios;
  cargarFilasDetalleLiqRep(chofer.filasDetalle);
}

async function abrirDetalleLiquidacionRepartidor(chofer){
  montarVistaDetalleLiqRep();
  liquidacionRepartidorAbriendo = { ...chofer, soloLectura: chofer.estado === "generada" };
  navegarA("detalle-liquidacion-repartidor");

  const p = periodoDesde(stateLiqRep.fechaReferencia);
  document.getElementById("liq-rep-nombre").textContent = tituloTexto(chofer.repartidor);
  document.getElementById("liq-rep-chip-vehiculo").textContent = tituloTexto(chofer.tipo_vehiculo) || "—";
  document.getElementById("liq-rep-fecha-inicio").textContent = formatearFecha(p.inicio);
  document.getElementById("liq-rep-fecha-fin").textContent = formatearFecha(p.fin);
  const estado = labelEstadoLiqRep(chofer.estado);
  document.getElementById("liq-rep-estado").innerHTML = `<span class="liq-chip liq-chip-dorado">${estado.texto}</span>`;
  document.getElementById("liq-rep-btn-confirmar").hidden = chofer.estado === "generada";
  document.getElementById("liq-rep-total-envios").textContent = "—";
  document.getElementById("liq-rep-monto-a-pagar").textContent = "—";
  document.getElementById("liq-rep-tarjetas").innerHTML = "";
  document.getElementById("liq-rep-tabla-detalle").innerHTML = `<tr><td colspan="8" class="sin-datos">Cargando…</td></tr>`;

  const bloquePagado = document.getElementById("liq-rep-bloque-pagado");
  if(chofer.estado === "generada" && chofer.registro){
    bloquePagado.hidden = false;
    document.getElementById("liq-rep-input-pagado").checked = !!chofer.registro.pagado;
    document.getElementById("liq-rep-input-fecha-pago").value = chofer.registro.fecha_pago || "";
    document.getElementById("liq-rep-input-quien-pago").value = chofer.registro.quien_pago || "";
  } else {
    bloquePagado.hidden = true;
  }

  await cargarResumenYDetalleLiqRep();
}

// ===================== PDF (individual y masivo) =====================
// Pedido 2026-12-29: el PDF de Repartidor NO es "igual al de Clientes" en
// todo -- comparte la tarjeta de encabezado (nombre, chips, fechas, Total
// envíos/Monto a pagar, mismo diseño que dibujarTarjetaCliente) y la tabla
// de resumen (dibujarTablaResumen, reusada tal cual), pero el PDF de
// Repartidor es un comprobante simple para mandar por WhatsApp: SIN
// logo/datos de la empresa (eso es membrete de Mercado Packs hacia un
// cliente, no un recibo para un repartidor) y SIN que el encabezado se
// repita en cada hoja -- solo aparece una vez, al principio del documento.

const PDF_MARGEN = 10;
const PDF_MARGEN_INFERIOR = 14;
// Páginas sin encabezado (todas menos la primera): arrancan pegadas al
// margen superior, no dejan el hueco de 32mm que sí necesita la primera
// página para el título + la tarjeta.
const PDF_Y_CONTINUACION = 14;
const PDF_PT_VALOR_TARJETA = 15; // mismo valor que liquidacion-vista.js (privado ahí, no exportado)

// Tarjeta de encabezado -- copia fiel del diseño de dibujarTarjetaCliente
// (js/ui/liquidacion-vista.js) adaptada a Repartidor: nombre + chip de
// vehículo + chip "Liquidación Semanal" (fijo, los repartidores siempre
// cobran semanal, a diferencia de Clientes que puede ser mensual) a la
// izquierda, tarjetas de Total envíos/Monto a pagar a la derecha.
function dibujarTarjetaRepartidor(doc, { repartidor, tipoVehiculo, fechaInicio, fechaFin, totalEnvios, montoAPagar, x, y, ancho }){
  const PAD = 4;
  const vehiculoLabel = tipoVehiculo ? tituloTexto(tipoVehiculo) : "Repartidor";
  const tipoLabel = "Liquidación Semanal";

  const tarjetasInfo = [
    { label: "TOTAL ENVÍOS", valor: String(totalEnvios || 0) },
    { label: "MONTO TOTAL A PAGAR", valor: formatearMoneda(montoAPagar || 0) },
  ];
  let anchoTarjeta = 0;
  tarjetasInfo.forEach(t => {
    doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_ETIQUETA);
    const wLabel = doc.getTextWidth(t.label);
    doc.setFontSize(PDF_PT_VALOR_TARJETA);
    const wValor = doc.getTextWidth(t.valor);
    anchoTarjeta = Math.max(anchoTarjeta, wLabel, wValor);
  });
  anchoTarjeta += 10;
  const gapTarjetas = 4;
  const altoTarjeta = 15;
  const anchoColumnaDerecha = anchoTarjeta * 2 + gapTarjetas;

  const gapColumnas = 6;
  const anchoColumnaIzquierda = ancho - 2 * PAD - anchoColumnaDerecha - gapColumnas;
  const PAD_CHIP = 2.6;
  doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_NOMBRE_CLIENTE);
  const nombreTexto = tituloTexto(repartidor) || "";
  const anchoNombre = doc.getTextWidth(nombreTexto);
  doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_ETIQUETA);
  const anchoChip1 = doc.getTextWidth(vehiculoLabel) + PAD_CHIP * 2;
  const anchoChip2 = doc.getTextWidth(tipoLabel) + PAD_CHIP * 2;
  const anchoConAmbosChips = anchoNombre + 4 + anchoChip1 + 3 + anchoChip2;
  const mostrarChipTipo = anchoConAmbosChips <= anchoColumnaIzquierda;

  const altoLineaNombre = 7;
  const altoChips = 5.4;
  const altoFila1 = Math.max(altoLineaNombre, altoChips);
  const altoFechas = 5;
  const gapFilas = 2.5;
  const altoColumnaIzquierda = altoFila1 + gapFilas + altoFechas;

  const altoContenido = Math.max(altoColumnaIzquierda, altoTarjeta);
  const RADIO = 2.2;
  const altoCaja = altoContenido + PAD * 2;

  doc.setDrawColor(...PDF_GRIS_LINEA);
  doc.setLineWidth(0.3);
  doc.roundedRect(x, y, ancho, altoCaja, RADIO, RADIO, "S");

  let yIzq = y + PAD + (altoContenido - altoColumnaIzquierda) / 2;
  doc.setTextColor(...PDF_NEGRO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_NOMBRE_CLIENTE);
  doc.text(nombreTexto, x + PAD, yIzq + altoLineaNombre * 0.72);
  let xChip = x + PAD + anchoNombre + 4;
  const yChipTop = yIzq + (altoFila1 - altoChips) / 2;
  xChip = dibujarChip(doc, vehiculoLabel, xChip, yChipTop, CHIP_BASE) + 3;
  if(mostrarChipTipo) dibujarChip(doc, tipoLabel, xChip, yChipTop, CHIP_BASE);
  yIzq += altoFila1 + gapFilas;

  const yFechaBase = yIzq + altoFechas * 0.8;
  dibujarIconoCalendario(doc, x + PAD, yFechaBase);
  doc.setFont(undefined, "normal"); doc.setFontSize(9); doc.setTextColor(...PDF_GRIS_TEXTO);
  let xFecha = x + PAD + 5;
  const textoFechaInicio = `Fecha inicio: ${formatearFecha(fechaInicio)}`;
  doc.text(textoFechaInicio, xFecha, yFechaBase);
  xFecha += doc.getTextWidth(textoFechaInicio) + 2;
  doc.text("|", xFecha, yFechaBase);
  xFecha += doc.getTextWidth("|") + 2;
  doc.text(`Fecha fin: ${formatearFecha(fechaFin)}`, xFecha, yFechaBase);

  const xDerecha = x + ancho - PAD - anchoColumnaDerecha;
  const yTarjetas = y + PAD + (altoContenido - altoTarjeta) / 2;
  tarjetasInfo.forEach((t, i) => {
    const xT = xDerecha + i * (anchoTarjeta + gapTarjetas);
    const xCentro = xT + anchoTarjeta / 2;
    doc.setFillColor(...PDF_NEGRO);
    doc.roundedRect(xT, yTarjetas, anchoTarjeta, altoTarjeta, RADIO, RADIO, "F");
    doc.setTextColor(...PDF_BLANCO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_ETIQUETA);
    doc.text(t.label, xCentro, yTarjetas + 5.8, { align: "center" });
    doc.setTextColor(...PDF_DORADO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_VALOR_TARJETA);
    doc.text(t.valor, xCentro, yTarjetas + 11.8, { align: "center" });
  });

  return y + altoCaja;
}

function dibujarTablaDetalleRepartidorPdf(doc, { filasDetalle, x, y, ancho, margenTop }){
  const body = (filasDetalle || []).map(f => [
    formatearFecha(f.fecha), f.tipo, tituloTexto(f.direccion) || "—", tituloTexto(f.localidad) || "—",
    f.zona || "—", f.tamano || "—", formatearMoneda(f.monto),
  ]);
  doc.autoTable({
    startY: y,
    margin: { top: margenTop, bottom: PDF_MARGEN_INFERIOR, left: x, right: x },
    head: [["Fecha", "Tipo", "Dirección / Detalle", "Localidad", "Zona", "Tamaño", { content: "Monto", styles: { halign: "right" } }]],
    body: body.length ? body : [[{ content: "Sin movimientos en este período.", colSpan: 7, styles: { halign: "center", textColor: PDF_GRIS_TEXTO } }]],
    columnStyles: { 6: { halign: "right" } },
    styles: { font: "helvetica", fontSize: PDF_PT_TABLA_CUERPO, cellPadding: 1.8, minCellHeight: MIN_ALTO_FILA, textColor: PDF_NEGRO, lineWidth: 0 },
    headStyles: { fillColor: PDF_NEGRO, textColor: PDF_BLANCO, fontStyle: "bold", fontSize: PDF_PT_TABLA_HEAD, cellPadding: 1.8, minCellHeight: MIN_ALTO_FILA_HEAD },
    alternateRowStyles: { fillColor: PDF_GRIS_FILA },
    theme: "plain",
  });
  return doc.lastAutoTable.finalY;
}

// Arma el documento jsPDF COMPLETO de un solo repartidor -- se usa tanto
// para la descarga individual como para cada archivo del .zip masivo (cada
// repartidor es SIEMPRE su propio documento: nunca varios repartidores
// comparten un PDF, porque cada uno se manda por WhatsApp por separado).
function generarDocumentoPdfRepartidor({ repartidor, tipoVehiculo, fechaInicio, fechaFin, totalEnvios, montoAPagar, filasResumen, filasDetalle }){
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const anchoPagina = doc.internal.pageSize.getWidth();
  const altoPaginaDoc = doc.internal.pageSize.getHeight();
  const anchoContenido = anchoPagina - PDF_MARGEN * 2;
  const dibujarEncabezado = () => {}; // no-op: el encabezado nunca se repite, solo va en la página 1

  let y = 15;
  doc.setTextColor(...PDF_NEGRO); doc.setFont(undefined, "bold"); doc.setFontSize(14);
  doc.text("Liquidación Semanal de Servicios", PDF_MARGEN, y);
  y += 4;
  doc.setFillColor(...PDF_DORADO);
  doc.rect(PDF_MARGEN, y, anchoContenido, 0.7, "F");
  y += 8;

  y = dibujarTarjetaRepartidor(doc, { repartidor, tipoVehiculo, fechaInicio, fechaFin, totalEnvios, montoAPagar, x: PDF_MARGEN, y, ancho: anchoContenido });
  y += 9;

  const grupos = agruparFilasResumen(filasResumen || []);
  const cantFilasResumen = grupos.reduce((acc, g) => acc + g.filas.length, 0) + 1;
  y = asegurarSeccionEntera(doc, { y, alturaEstimada: estimarAltoTabla(cantFilasResumen, 1) + 10, altoPaginaDoc, margenInferior: PDF_MARGEN_INFERIOR, dibujarEncabezado, yInicialPagina: PDF_Y_CONTINUACION });
  doc.setTextColor(...PDF_NEGRO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_TITULO_SECCION);
  doc.text("RESUMEN POR CORDÓN Y EXTRAS", PDF_MARGEN, y);
  y += 6;
  y = dibujarTablaResumen(doc, { filasResumen, totalPaquetes: totalEnvios, montoAPagar, x: PDF_MARGEN, y, ancho: anchoContenido, dibujarEncabezado });
  y += 9;

  const cantFilasDetalle = (filasDetalle || []).length + 1;
  y = asegurarSeccionEntera(doc, { y, alturaEstimada: estimarAltoTabla(cantFilasDetalle, 1) + 10, altoPaginaDoc, margenInferior: PDF_MARGEN_INFERIOR, dibujarEncabezado, yInicialPagina: PDF_Y_CONTINUACION });
  doc.setTextColor(...PDF_NEGRO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_TITULO_SECCION);
  doc.text("DETALLE DE LA SEMANA", PDF_MARGEN, y);
  y += 6;
  dibujarTablaDetalleRepartidorPdf(doc, { filasDetalle, x: PDF_MARGEN, y, ancho: anchoContenido, margenTop: PDF_Y_CONTINUACION });

  const totalPaginas = doc.internal.getNumberOfPages();
  for(let p = 1; p <= totalPaginas; p++){
    doc.setPage(p);
    doc.setFontSize(PDF_PT_ETIQUETA); doc.setTextColor(...PDF_GRIS_TEXTO); doc.setFont(undefined, "normal");
    doc.text(`Liquidación ${tituloTexto(repartidor) || ""}`, PDF_MARGEN, altoPaginaDoc - 7);
    doc.text(`Página ${p} de ${totalPaginas}`, anchoPagina - PDF_MARGEN, altoPaginaDoc - 7, { align: "right" });
  }
  return doc;
}

// Trae del snapshot congelado (si ya está generada) o calcula en vivo
// (resto de estados) -- misma lógica que usan la pantalla de detalle y el
// masivo, unificada acá para no repetirla en los 2 lugares que arman PDF.
async function obtenerDatosPdfRepartidor(fila, periodo){
  if(fila.estado === "generada" && fila.registro){
    const [{ data: fr }, { data: fd }] = await Promise.all([
      sb.from("liquidacion_repartidor_detalle").select("grupo,item,cantidad,precio,monto,orden").eq("liquidacion_repartidor_id", fila.registro.id).order("orden"),
      sb.from("liquidacion_repartidor_detalle_envio").select("tipo,fecha,direccion,localidad,zona,tamano,monto,id_interno").eq("liquidacion_repartidor_id", fila.registro.id).order("fecha"),
    ]);
    return { filasResumen: fr || [], filasDetalle: fd || [], totalEnvios: fila.registro.cantidad_envios, montoAPagar: fila.registro.monto_a_pagar };
  }
  const [{ data: fr, error: e1 }, { data: fd, error: e2 }] = await Promise.all([
    sb.rpc("resumen_matriz_liquidacion_repartidor", { p_chofer_id: fila.chofer_id, p_fecha_inicio: periodo.inicio, p_fecha_fin: periodo.fin }),
    sb.rpc("detalle_liquidacion_repartidor", { p_chofer_id: fila.chofer_id, p_fecha_inicio: periodo.inicio, p_fecha_fin: periodo.fin }),
  ]);
  if(e1 || e2) throw e1 || e2;
  const filasResumen = fr || [];
  const t = totalesDesdeMatriz(filasResumen);
  return { filasResumen, filasDetalle: fd || [], totalEnvios: t.cantidad_envios, montoAPagar: t.monto_a_pagar };
}

async function descargarPdfLiquidacionRepartidorActual(){
  const chofer = liquidacionRepartidorAbriendo;
  if(!chofer || !chofer.filasResumen) return;
  const p = periodoDesde(stateLiqRep.fechaReferencia);
  const doc = generarDocumentoPdfRepartidor({
    repartidor: chofer.repartidor, tipoVehiculo: chofer.tipo_vehiculo,
    fechaInicio: p.inicio, fechaFin: p.fin,
    totalEnvios: chofer.cantidadEnviosCalculada, montoAPagar: chofer.montoAPagarCalculado,
    filasResumen: chofer.filasResumen, filasDetalle: chofer.filasDetalle,
  });
  doc.save(`Liquidacion ${tituloTexto(chofer.repartidor) || ""} ${p.inicio} a ${p.fin}.pdf`);
}

// Masivo: liquida (si hiciera falta) y descarga un .zip con UN PDF POR
// REPARTIDOR -- pedido explícito 2026-12-29: no sirve un PDF combinado
// porque cada comprobante se manda por WhatsApp a un repartidor distinto.
// mapConLimite ahora vive en liquidacion-vista.js (compartido con el mismo
// masivo de Liquidación Clientes, ver generarPdfMasivoClientes).

// Pedido 2026-12-29 (seguimiento): con varias decenas de repartidores en
// el período, la versión anterior (una consulta + un PDF por repartidor,
// EN SERIE, esperando que termine uno para recién arrancar el siguiente)
// tardaba varios minutos sin ningún indicio de progreso -- daba la
// sensación de que el botón estaba colgado. Ahora: 1) los datos de TODOS
// los repartidores se traen en paralelo (de a 6 a la vez, para no saturar
// la conexión), y 2) el armado de cada PDF (síncrono, pesado: jsPDF +
// autoTable) cede el hilo entre uno y otro (`setTimeout 0`) para que la
// pestaña no se congele, mientras `onProgreso` actualiza el texto del
// botón ("Generando 7/42…") -- la UI deja de parecer colgada aunque el
// trabajo real tarde lo mismo.
async function generarPdfMasivoRepartidores(filas, periodo, onProgresoDatos, onProgresoPdf){
  let traidos = 0;
  const datosPorFila = await mapConLimite(filas, 6, async (fila)=>{
    try { return { fila, datos: await obtenerDatosPdfRepartidor(fila, periodo) }; }
    catch(err){ console.error(`Error trayendo datos de liquidación de ${fila.repartidor}:`, err); return { fila, datos: null }; }
    finally { traidos++; if(onProgresoDatos) onProgresoDatos(traidos, filas.length); }
  });

  const zip = new JSZip();
  const vistos = new Set();
  let hechos = 0;
  for(const { fila, datos } of datosPorFila){
    hechos++;
    if(onProgresoPdf) onProgresoPdf(hechos, datosPorFila.length);
    if(!datos) continue; // el error de este repartidor puntual ya quedó logueado arriba -- se sigue con el resto
    const doc = generarDocumentoPdfRepartidor({
      repartidor: fila.repartidor, tipoVehiculo: fila.tipo_vehiculo,
      fechaInicio: periodo.inicio, fechaFin: periodo.fin,
      totalEnvios: datos.totalEnvios, montoAPagar: datos.montoAPagar,
      filasResumen: datos.filasResumen, filasDetalle: datos.filasDetalle,
    });
    let nombreArchivo = `Liquidacion ${tituloTexto(fila.repartidor) || fila.chofer_id} ${periodo.inicio} a ${periodo.fin}.pdf`;
    // Dos repartidores con el mismo nombre no se pisan dentro del .zip.
    if(vistos.has(nombreArchivo)){
      nombreArchivo = `Liquidacion ${tituloTexto(fila.repartidor) || fila.chofer_id} (${fila.chofer_id}) ${periodo.inicio} a ${periodo.fin}.pdf`;
    }
    vistos.add(nombreArchivo);
    zip.file(nombreArchivo, doc.output("blob"));
    await new Promise(r => setTimeout(r, 0));
  }
  // compression:"STORE" (sin comprimir) -- un PDF ya viene comprimido
  // internamente, volver a comprimirlo con DEFLATE es puro gasto de CPU
  // sin bajar casi nada el tamaño final, y acá lo que más importa es no
  // sumar más tiempo de bloqueo al final del proceso.
  const zipBlob = await zip.generateAsync({ type: "blob", compression: "STORE" });
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Liquidaciones Repartidores ${periodo.inicio} a ${periodo.fin}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export { prepararLiquidacionRepartidores };
