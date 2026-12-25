// Módulo Colectas (pedido 2026-12-17): submenú "Historial" — responder
// "¿cuántas colectas se hicieron y cuánto fue el monto total?" para un
// rango de fechas (ej. la semana). Pantalla de solo lectura, filas de
// `colectas_diarias` ya efectivas (no se edita nada acá, para eso está
// Seguimiento).
import { sb } from "../core/supabase.js";
import { tituloTexto } from "../core/formato.js";
import { fechaART, lunesDeSemana } from "../core/fechas.js";
import { crearComboGenerico, crearPopoverGenerico, agregarOpcionesCombo } from "../ui/combos.js";

let filas = []; // colectas_diarias del rango, con chofer/tienda ya resueltos
let tiendasDelRango = []; // {did_cliente, nombre} únicas, para el combo de Tienda
let busqueda = "";
let filtros = { chofer: "", tienda: "", estado: "" };
let filtrosColectasHistorialListos = false;
let cargando = false;

function formatoMoneda(n){
  return "$ " + Number(n || 0).toLocaleString("es-AR", { minimumFractionDigits: 2 });
}

// Pedido 2026-12-18: fechas en pantalla siempre DD/MM/AAAA (regla pedida
// como global para el sistema -- acá se aplica en Historial, que es la
// pantalla donde se reportó; aplicarla al resto de pantallas existentes
// es un trabajo aparte, no incluido en este cambio).
function formatoFechaAR(fechaIso){
  if(!fechaIso) return "—";
  const [anio, mes, dia] = fechaIso.slice(0, 10).split("-");
  return `${dia}/${mes}/${anio}`;
}

function formatoHoraLlegada(iso){
  if(!iso) return "—";
  return new Date(iso).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
}

function inicializarFiltrosColectasHistorial(){
  if(filtrosColectasHistorialListos) return;
  filtrosColectasHistorialListos = true;
  crearPopoverGenerico("popover-filtros-colectas-historial");
  crearComboGenerico("combo-chofer-colectas-historial", (valor)=>{ filtros.chofer = valor; render(); });
  crearComboGenerico("combo-tienda-colectas-historial", (valor)=>{ filtros.tienda = valor; render(); });
  crearComboGenerico("combo-estado-colectas-historial", (valor)=>{ filtros.estado = valor; render(); });
}

function repoblarCombosDinamicos(){
  const listaChofer = document.querySelector("#combo-chofer-colectas-historial .combo-filtro-lista");
  listaChofer.innerHTML = `<li data-valor="" aria-selected="${!filtros.chofer}">Todos</li>`;
  const choferesUnicos = [...new Map(filas.filter(f => f.chofer_id).map(f => [f.chofer_id, f.choferes_roster])).entries()]
    .map(([id, c]) => ({ valor: String(id), texto: tituloTexto(c ? c.nombre : "") }))
    .sort((a, b) => a.texto.localeCompare(b.texto));
  agregarOpcionesCombo("combo-chofer-colectas-historial", choferesUnicos);

  const listaTienda = document.querySelector("#combo-tienda-colectas-historial .combo-filtro-lista");
  listaTienda.innerHTML = `<li data-valor="" aria-selected="${!filtros.tienda}">Todas</li>`;
  tiendasDelRango = [...new Map(filas.filter(f => f.did_cliente).map(f => [f.did_cliente, f.lightdata_clientes])).entries()]
    .map(([did, c]) => ({ valor: String(did), texto: tituloTexto((c && c.nombre_fantasia) || "") }))
    .sort((a, b) => a.texto.localeCompare(b.texto));
  agregarOpcionesCombo("combo-tienda-colectas-historial", tiendasDelRango);
}

async function cargarResumen(desde, hasta){
  const cont = document.getElementById("kpis-colectas-historial");
  cont.innerHTML = `<div class="kpi-ruta"><div class="label">Cargando…</div></div>`.repeat(4);
  const chofer_id = filtros.chofer ? Number(filtros.chofer) : null;
  const did_cliente = filtros.tienda ? Number(filtros.tienda) : null;
  const { data, error } = await sb.rpc("colectas_historial_resumen", {
    p_desde: desde, p_hasta: hasta, p_chofer_id: chofer_id, p_did_cliente: did_cliente,
  });
  if(error){
    console.error("Error cargando resumen de historial de colectas:", error);
    cont.innerHTML = `<div class="kpi-ruta"><div class="label">No se pudo cargar el resumen.
      <button type="button" class="btn-filtrar" id="btn-reintentar-resumen-colectas-historial">Reintentar</button></div></div>`;
    document.getElementById("btn-reintentar-resumen-colectas-historial")
      .addEventListener("click", ()=> cargarResumen(desde, hasta));
    return;
  }
  const r = (data && data[0]) || { cantidad_total: 0, cantidad_realizada: 0, cantidad_pendiente: 0, monto_total: 0, monto_realizado: 0 };
  cont.innerHTML = `
    <div class="kpi-ruta"><div class="label"><i data-lucide="package-check"></i>Colectas realizadas</div><div class="valor">${r.cantidad_realizada}</div></div>
    <div class="kpi-ruta"><div class="label"><i data-lucide="clock"></i>Pendientes</div><div class="valor">${r.cantidad_pendiente}</div></div>
    <div class="kpi-ruta"><div class="label"><i data-lucide="list"></i>Total del período</div><div class="valor">${r.cantidad_total}</div></div>
    <div class="kpi-ruta"><div class="label"><i data-lucide="circle-dollar-sign"></i>Monto realizado</div><div class="valor">${formatoMoneda(r.monto_realizado)}</div></div>`;
  lucide.createIcons();
}

async function cargarDetalle(desde, hasta){
  const { data, error } = await sb.from("colectas_diarias")
    .select("id,fecha,chofer_id,did_cliente,direccion,hora_colecta,llego,hora_llegada,monto,observacion,choferes_roster(nombre),lightdata_clientes(nombre_fantasia)")
    .gte("fecha", desde).lte("fecha", hasta)
    .order("fecha", { ascending: false }).order("hora_colecta", { ascending: true });
  if(error){ console.error("Error cargando detalle de historial de colectas:", error); return false; }
  filas = data || [];
  return true;
}

function render(){
  const tbody = document.getElementById("tabla-colectas-historial");
  const texto = busqueda.trim().toLowerCase();
  const filasFiltradas = filas.filter(f => {
    if(filtros.chofer && String(f.chofer_id) !== filtros.chofer) return false;
    if(filtros.tienda && String(f.did_cliente) !== filtros.tienda) return false;
    if(filtros.estado === "pendiente" && f.llego) return false;
    if(filtros.estado === "llegada" && !f.llego) return false;
    if(texto){
      const tienda = (f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "";
      const chofer = (f.choferes_roster && f.choferes_roster.nombre) || "";
      const haystack = `${tienda} ${f.direccion} ${chofer}`.toLowerCase();
      if(!haystack.includes(texto)) return false;
    }
    return true;
  });

  if(!filasFiltradas.length){
    tbody.innerHTML = `<tr><td colspan="9" class="sin-datos">No hay colectas en este rango con los filtros elegidos.</td></tr>`;
    return;
  }

  tbody.innerHTML = filasFiltradas.map(f => {
    const nombreTienda = tituloTexto((f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "") || (f.did_cliente ? "" : "Particular");
    const chofer = f.choferes_roster ? tituloTexto(f.choferes_roster.nombre) : "Sin asignar";
    const hora = f.hora_colecta ? f.hora_colecta.slice(0, 5) : "—";
    const estado = f.llego
      ? `<span class="badge verde">Realizada</span>`
      : `<span class="badge gris">Pendiente</span>`;
    return `<tr>
      <td>${formatoFechaAR(f.fecha)}</td>
      <td class="celda-texto-solo" title="${nombreTienda}">${nombreTienda}</td>
      <td class="celda-texto-solo" title="${tituloTexto(f.direccion)}">${tituloTexto(f.direccion)}</td>
      <td>${chofer}</td>
      <td>${hora}</td>
      <td>${formatoHoraLlegada(f.hora_llegada)}</td>
      <td>${estado}</td>
      <td>${formatoMoneda(f.monto)}</td>
      <td class="celda-texto-solo" title="${f.observacion ? tituloTexto(f.observacion) : ""}">${f.observacion ? tituloTexto(f.observacion) : "—"}</td>
    </tr>`;
  }).join("");
}

async function cargarTodo(){
  if(cargando) return;
  cargando = true;
  const desde = document.getElementById("colectas-historial-desde").value;
  const hasta = document.getElementById("colectas-historial-hasta").value;
  if(!desde || !hasta || desde > hasta){
    cargando = false;
    return;
  }
  document.getElementById("tabla-colectas-historial").innerHTML = `<tr><td colspan="9" class="sin-datos">Cargando…</td></tr>`;
  const [ok] = await Promise.all([
    cargarDetalle(desde, hasta),
    cargarResumen(desde, hasta),
  ]);
  if(ok) repoblarCombosDinamicos();
  render();
  cargando = false;
}

export async function cargarColectasHistorial(){
  inicializarFiltrosColectasHistorial();

  const inputDesde = document.getElementById("colectas-historial-desde");
  const inputHasta = document.getElementById("colectas-historial-hasta");
  if(!inputDesde.value || !inputHasta.value){
    const hoy = fechaART(0);
    inputDesde.value = lunesDeSemana(hoy);
    inputHasta.value = hoy;
  }

  if(!document.getElementById("colectas-historial-desde").dataset.listo){
    inputDesde.dataset.listo = "1";
    inputHasta.dataset.listo = "1";
    inputDesde.addEventListener("change", cargarTodo);
    inputHasta.addEventListener("change", cargarTodo);
    document.getElementById("buscar-colectas-historial").addEventListener("input", (e)=>{
      busqueda = e.target.value;
      render();
    });
  }

  await cargarTodo();
}
