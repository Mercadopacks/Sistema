// Módulo Colectas (pedido 2026-12-09/10, rediseño 2026-12-15/16): submenú
// "Planificación" — una sola grilla con TODAS las direcciones/turnos de
// colecta de las tiendas activas, donde se carga la dirección y se asigna
// chofer + horario sin saltar de pantalla.
//
// Pedido 2026-12-16: se simplifica a 1 chofer por colecta (antes existía
// la posibilidad de "varios choferes por colecta", con su propio modal de
// asignación — en los datos reales nunca se usó, siempre fue 1 a 1).
// Chofer + Precio pasan a cargarse DENTRO del modal de alta/edición, no
// más inline en la grilla ni en un modal aparte. Se saca también el
// campo Turno de la UI (no tiene relación con el pago del chofer, eso se
// decide por chofer en choferes_roster_turno — ver colectas-seguimiento.js)
// y el de Código/Observaciones, para dejar la grilla con exactamente los
// campos pedidos.
import { sb } from "../core/supabase.js";
import { tituloTexto } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { crearComboGenerico, crearMultiSelectGenerico, crearPopoverGenerico, agregarOpcionesCombo } from "../ui/combos.js";
import { cargarAdminClientes, obtenerAdminClientesData } from "../admin/clientes.js";
import { nombreCliente } from "../core/catalogos.js";
import { cargarChoferesActivos, obtenerChoferesActivos } from "../admin/colectas-asignacion.js";
import { fechaART } from "../core/fechas.js";

const SVG_WHATSAPP = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.74.46 3.45 1.32 4.95L2 22l5.25-1.38c1.45.79 3.08 1.2 4.78 1.2h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0012.05 2h-.01zm5.81 14.17c-.24.68-1.42 1.3-1.96 1.38-.5.08-1.13.11-1.82-.11-.42-.13-.96-.3-1.65-.6-2.91-1.26-4.8-4.18-4.95-4.38-.14-.2-1.18-1.57-1.18-2.99s.74-2.12 1-2.41c.26-.29.57-.36.76-.36.19 0 .38 0 .55.01.17.01.41-.07.64.49.24.58.81 2 .88 2.14.07.14.12.31.02.5-.1.19-.15.31-.29.48-.14.17-.3.38-.43.51-.14.14-.29.3-.12.58.17.29.75 1.24 1.62 2.01 1.11.99 2.05 1.3 2.34 1.44.29.14.46.12.63-.07.17-.19.72-.84.92-1.13.19-.29.38-.24.64-.14.26.1 1.65.78 1.93.92.29.14.48.21.55.33.07.12.07.68-.17 1.36z"/></svg>`;

// Pedido 2026-12-18: el geocoding al guardar se movió a la pestaña
// Sucursales de Configuración · Clientes (js/admin/clientes.js) -- ahí es
// donde ahora se carga/corrige la dirección real; este modal solo ELIGE
// una sucursal ya ubicada.

let colectasData = []; // clientes_colectas activas (de tiendas habilitadas) + su única asignación activa (si tiene)
let busqueda = "";
let colectaEditandoId = null; // null = alta nueva
let tiendaSeleccionadaAlta = null; // did elegido en el combo de Tienda (solo alta)
let filtros = { tienda: "", localidad: "", chofer: "", dias: "" };
let orden = { key: "", dir: "asc" };

export async function cargarColectasPlanificacion(){
  // Pedido 2026-12-19: se saca la llamada a cargarLocalidadesCatalogo() --
  // no existía (nunca se exportó desde ningún módulo), así que el
  // ReferenceError tiraba abajo TODA la carga de la pantalla antes de
  // llegar a cargarColectas() (bug real: la grilla quedaba vacía aunque
  // clientes_colectas sí tuviera datos). El combo de Localidad del editor
  // de Sucursal (clientes.js) carga su propio catálogo por su cuenta.
  await Promise.all([cargarAdminClientes(), cargarChoferesActivos()]);
  await cargarColectas();
  inicializarFiltrosColectasPlanificacion();
  inicializarMensajesColectas();
}

async function cargarColectas(){
  const tbody = document.getElementById("tabla-colectas-planificacion");
  tbody.innerHTML = `<tr><td colspan="8" class="sin-datos">Cargando…</td></tr>`;

  const { data, error } = await sb.from("clientes_colectas")
    .select("id,did_cliente,sucursal_id,direccion,localidad,dias,hora,refuerzo,escaneo_en_sitio,latitud,longitud,lightdata_clientes(nombre_fantasia,codigo,habilitado)")
    .eq("activo", true)
    .order("direccion");
  if(error){
    console.error("Error cargando clientes_colectas:", error);
    tbody.innerHTML = `<tr><td colspan="8" class="sin-datos">Error cargando los datos. <button type="button" class="btn-filtrar" id="btn-reintentar-colectas-planificacion">Reintentar</button></td></tr>`;
    document.getElementById("btn-reintentar-colectas-planificacion").addEventListener("click", cargarColectas);
    return;
  }
  // Solo tiendas activas (habilitado=true) — pedido explícito del usuario.
  const filas = (data || []).filter(f => f.lightdata_clientes && f.lightdata_clientes.habilitado);

  let asignacionPorColecta = {};
  const ids = filas.map(f => f.id);
  if(ids.length){
    const { data: asigs, error: errAsig } = await sb.from("colectas_asignacion")
      .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre,telefono)")
      .eq("activo", true).in("clientes_colectas_id", ids);
    if(errAsig) console.error("Error cargando colectas_asignacion:", errAsig);
    (asigs || []).forEach(a => { asignacionPorColecta[a.clientes_colectas_id] = a; });
  }
  colectasData = filas.map(f => ({ ...f, asignacion: asignacionPorColecta[f.id] || null }));
  render();
}

function valorOrden(f, key){
  switch(key){
    case "tienda": return ((f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "").toLowerCase();
    case "direccion": return (f.direccion || "").toLowerCase();
    case "localidad": return (f.localidad || "").toLowerCase();
    case "dias": return (f.dias || "").toLowerCase();
    case "hora": return f.hora || "99:99";
    case "chofer": return f.asignacion && f.asignacion.choferes_roster ? f.asignacion.choferes_roster.nombre.toLowerCase() : "zzz";
    case "precio": return f.asignacion ? Number(f.asignacion.precio) : -1;
    default: return "";
  }
}

function render(){
  const tbody = document.getElementById("tabla-colectas-planificacion");
  const q = busqueda;
  let filas = colectasData.filter(f => {
    if(filtros.tienda && String(f.did_cliente) !== filtros.tienda) return false;
    if(filtros.localidad && (f.localidad || "") !== filtros.localidad) return false;
    if(filtros.chofer){
      const choferId = f.asignacion ? String(f.asignacion.chofer_id) : "";
      if(choferId !== filtros.chofer) return false;
    }
    if(filtros.dias && (f.dias || "") !== filtros.dias) return false;
    return true;
  });
  if(q){
    filas = filas.filter(f =>
      ((f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "").toLowerCase().includes(q) ||
      (f.direccion || "").toLowerCase().includes(q)
    );
  }
  if(orden.key){
    filas = filas.slice().sort((a, b)=>{
      const va = valorOrden(a, orden.key), vb = valorOrden(b, orden.key);
      if(va < vb) return orden.dir === "asc" ? -1 : 1;
      if(va > vb) return orden.dir === "asc" ? 1 : -1;
      return 0;
    });
  }
  document.querySelectorAll("#vista-colectas-planificacion th.ordenable").forEach(th=>{
    const flecha = th.querySelector(".flecha");
    if(th.dataset.sort === orden.key){ flecha.textContent = orden.dir === "asc" ? "▲" : "▼"; flecha.classList.add("activa"); }
    else { flecha.textContent = "↕"; flecha.classList.remove("activa"); }
  });

  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="8" class="sin-datos">Sin direcciones de colecta cargadas para tiendas activas.</td></tr>`;
    return;
  }
  tbody.innerHTML = filas.map(f => {
    const nombreTienda = tituloTexto((f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "");
    const direccion = tituloTexto(f.direccion);
    const localidad = tituloTexto(f.localidad || "");
    const dias = tituloTexto(f.dias || "");
    const chofer = f.asignacion && f.asignacion.choferes_roster ? tituloTexto(f.asignacion.choferes_roster.nombre) : "—";
    const precio = f.asignacion ? `$ ${Number(f.asignacion.precio).toLocaleString("es-AR", { minimumFractionDigits: 2 })}` : "—";
    // Pedido 2026-12-17: avisar en la grilla, sin tener que abrir el mapa
    // de Seguimiento, qué direcciones todavía no se pudieron ubicar (no
    // va a aparecer un pin para esa colecta hasta corregirla).
    const sinUbicar = f.latitud == null || f.longitud == null;
    const avisoUbicacion = sinUbicar
      ? ` <i data-lucide="alert-triangle" class="icono-sin-ubicar" title="No se pudo ubicar en el mapa — revisar la dirección"></i>`
      : "";
    const avisoEscaneo = f.escaneo_en_sitio
      ? ` <i data-lucide="scan-line" style="width:14px; height:14px; color:#1f6fb2; vertical-align:-2px;" title="El retiro lo escanea una persona en el local, no el chofer asignado"></i>`
      : "";
    return `
    <tr data-id="${f.id}">
      <td class="celda-texto-solo" title="${nombreTienda}">${nombreTienda || "—"}${avisoEscaneo}</td>
      <td class="celda-texto-solo" title="${direccion}">${direccion}${avisoUbicacion}</td>
      <td class="celda-texto-solo" title="${localidad}">${localidad || "—"}</td>
      <td class="celda-texto-solo" title="${dias}">${dias || "—"}</td>
      <td>${f.hora ? f.hora.slice(0, 5) : "—"}</td>
      <td>${chofer}</td>
      <td>${precio}</td>
      <td class="col-opciones">
        <span class="opciones-fila">
          <button type="button" class="btn-icono-chico editar-colecta" data-id="${f.id}" title="Editar"><i data-lucide="pencil"></i></button>
          <button type="button" class="btn-icono-chico borrar-colecta" data-id="${f.id}" title="Eliminar"><i data-lucide="trash-2"></i></button>
        </span>
      </td>
    </tr>`;
  }).join("");
  lucide.createIcons();
}

document.getElementById("buscar-colectas-planificacion").addEventListener("input", (e)=>{
  busqueda = e.target.value.trim().toLowerCase();
  render();
});

document.querySelectorAll("#vista-colectas-planificacion th.ordenable").forEach(th=>{
  th.addEventListener("click", ()=>{
    const key = th.dataset.sort;
    if(orden.key === key) orden.dir = orden.dir === "asc" ? "desc" : "asc";
    else orden = { key, dir: "asc" };
    render();
  });
});

// ----- Filtros (popover "Filtrar": Tienda/Localidad/Chofer asignado) -----
let filtrosColectasPlanificacionListos = false;
function inicializarFiltrosColectasPlanificacion(){
  crearPopoverGenerico("popover-filtros-colectas-planificacion");
  if(filtrosColectasPlanificacionListos) return;
  filtrosColectasPlanificacionListos = true;

  const tiendasUnicas = [...new Map(colectasData.map(f => [f.did_cliente, f])).values()]
    .map(f => ({ valor: String(f.did_cliente), texto: tituloTexto(nombreCliente(f.lightdata_clientes || {})) || "—" }))
    .sort((a, b) => a.texto.localeCompare(b.texto));
  agregarOpcionesCombo("combo-tienda-colectas-planificacion", tiendasUnicas);
  crearComboGenerico("combo-tienda-colectas-planificacion", (valor)=>{ filtros.tienda = valor; render(); });

  const localidadesUnicas = [...new Set(colectasData.map(f => f.localidad).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b))
    .map(l => ({ valor: l, texto: tituloTexto(l) }));
  agregarOpcionesCombo("combo-localidad-colectas-planificacion", localidadesUnicas);
  crearComboGenerico("combo-localidad-colectas-planificacion", (valor)=>{ filtros.localidad = valor; render(); });

  const choferesAsignados = [...new Map(
    colectasData.filter(f => f.asignacion).map(f => [f.asignacion.chofer_id, f.asignacion.choferes_roster])
  ).entries()]
    .map(([id, c]) => ({ valor: String(id), texto: tituloTexto(c.nombre) }))
    .sort((a, b) => a.texto.localeCompare(b.texto));
  agregarOpcionesCombo("combo-chofer-colectas-planificacion", choferesAsignados);
  crearComboGenerico("combo-chofer-colectas-planificacion", (valor)=>{ filtros.chofer = valor; render(); });

  const diasUnicos = [...new Set(colectasData.map(f => f.dias).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b))
    .map(d => ({ valor: d, texto: tituloTexto(d) }));
  agregarOpcionesCombo("combo-dias-colectas-planificacion", diasUnicos);
  crearComboGenerico("combo-dias-colectas-planificacion", (valor)=>{ filtros.dias = valor; render(); });
}

// ----- Asignación de chofer/precio (1 por colecta, se guarda junto con la
// dirección en el mismo modal — ver abrirFormColecta/guardar más abajo).
// Devuelve { ok, asignacion } -- `asignacion` es la fila final (o null si
// se desasignó), para que el llamador la use directo sin tener que volver
// a buscarla en `colectasData` (una colecta recién creada todavía no
// existe ahí en el momento de este llamado). -----
async function guardarAsignacion(colectaId, asigActual, choferId, precio){
  if(!choferId){
    if(asigActual){
      const { error } = await sb.from("colectas_asignacion").update({ activo: false }).eq("id", asigActual.id);
      if(error){ console.error(error); return { ok: false, asignacion: asigActual }; }
    }
    return { ok: true, asignacion: null };
  }
  if(asigActual){
    if(asigActual.chofer_id === choferId && Number(asigActual.precio) === precio) return { ok: true, asignacion: asigActual };
    const { data, error } = await sb.from("colectas_asignacion")
      .update({ chofer_id: choferId, precio }).eq("id", asigActual.id)
      .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre,telefono)").single();
    if(error){ console.error("Error actualizando colectas_asignacion:", error); return { ok: false, asignacion: asigActual }; }
    return { ok: true, asignacion: data };
  }
  const { data, error } = await sb.from("colectas_asignacion")
    .insert({ clientes_colectas_id: colectaId, chofer_id: choferId, precio })
    .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre,telefono)").single();
  if(error){ console.error("Error creando colectas_asignacion:", error); return { ok: false, asignacion: null }; }
  return { ok: true, asignacion: data };
}

document.getElementById("tabla-colectas-planificacion").addEventListener("click", async (e)=>{
  const btnEditar = e.target.closest(".editar-colecta");
  const btnBorrar = e.target.closest(".borrar-colecta");
  if(btnEditar){
    const fila = colectasData.find(f => f.id === Number(btnEditar.dataset.id));
    if(fila) abrirFormColecta(fila);
  }
  if(btnBorrar) await borrarColecta(Number(btnBorrar.dataset.id));
});

async function borrarColecta(id){
  if(!(await mostrarConfirmacion("¿Borrar esta colecta? No se puede deshacer."))) return;
  const { error } = await sb.from("clientes_colectas").delete().eq("id", id);
  if(error){ console.error(error); await mostrarAviso("No se pudo borrar."); return; }
  colectasData = colectasData.filter(f => f.id !== id);
  render();
}

// ----- Alta/edición (dirección + chofer + precio, un solo modal, SIN
// anidar — se abre siempre directo desde la grilla) -----
const DIAS_SEMANA = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];

// Pedido 2026-12-18: Dirección/Localidad dejan de cargarse sueltas acá —
// pasan a vivir en el catálogo de Sucursales por cliente (Configuración ·
// Clientes, clientes_sucursales), con su propio lat/lng ya geocodificado.
// Este modal pasa a ELEGIR una sucursal en vez de tipear una dirección.
let sucursalSeleccionadaForm = null;
let sucursalesFormCache = []; // sucursales de la tienda elegida en ESTE modal
let comboSucursalFormListo = false;
async function poblarComboSucursalColecta(did, sucursalIdActual){
  sucursalSeleccionadaForm = sucursalIdActual || null;
  const btn = document.querySelector("#colecta-sucursal-combo .combo-filtro-btn");
  const lista = document.querySelector("#colecta-sucursal-combo .combo-filtro-lista");
  const estado = document.getElementById("colecta-sucursal-estado");
  if(!did){
    sucursalesFormCache = [];
    btn.textContent = "— Elegí una tienda primero —";
    lista.innerHTML = `<li data-valor="" aria-selected="true">— Elegí una tienda primero —</li>`;
    estado.textContent = "";
  } else {
    btn.textContent = "Cargando…";
    const { data, error } = await sb.from("clientes_sucursales")
      .select("id,nombre,direccion,localidad,latitud,longitud").eq("did_cliente", did).eq("activo", true).order("nombre");
    if(error) console.error("Error cargando clientes_sucursales:", error);
    sucursalesFormCache = data || [];
    const actual = sucursalIdActual ? sucursalesFormCache.find(s => s.id === sucursalIdActual) : null;
    if(!sucursalesFormCache.length){
      btn.textContent = "— Sin sucursales cargadas —";
      lista.innerHTML = `<li data-valor="">— Sin sucursales cargadas —</li>`;
      estado.textContent = "Esta tienda no tiene sucursales cargadas — agregalas en Configuración · Clientes.";
    } else {
      btn.textContent = actual ? `${actual.nombre} — ${actual.direccion}` : "— Elegir —";
      lista.innerHTML = `<li data-valor="" ${!sucursalIdActual ? 'aria-selected="true"' : ""}>— Elegir —</li>` +
        sucursalesFormCache.map(s => `<li data-valor="${s.id}" ${s.id === sucursalIdActual ? 'aria-selected="true"' : ""}>${s.nombre} — ${s.direccion}</li>`).join("");
      estado.textContent = "";
    }
  }
  if(!comboSucursalFormListo){
    comboSucursalFormListo = true;
    crearComboGenerico("colecta-sucursal-combo", (valor)=>{ sucursalSeleccionadaForm = Number(valor) || null; });
  }
}

// Pedido 2026-12-18: Repartidor pasa de <select> nativo a combo buscable
// (mismo componente que el resto del sistema) -- con el roster completo
// de choferes activos, un <select> sin buscador era incómodo para elegir.
let repartidorSeleccionadoForm = null;
let comboRepartidorFormListo = false;
function poblarComboRepartidorColecta(choferIdActual){
  repartidorSeleccionadoForm = choferIdActual || null;
  const opciones = obtenerChoferesActivos();
  const choferActual = choferIdActual ? opciones.find(c => c.id === choferIdActual) : null;
  const btn = document.querySelector("#colecta-repartidor-combo .combo-filtro-btn");
  const lista = document.querySelector("#colecta-repartidor-combo .combo-filtro-lista");
  btn.textContent = choferActual ? tituloTexto(choferActual.nombre) : "— Sin asignar —";
  lista.innerHTML = `<li data-valor="" ${!choferIdActual ? 'aria-selected="true"' : ""}>— Sin asignar —</li>` +
    opciones.map(c => `<li data-valor="${c.id}" ${c.id === choferIdActual ? 'aria-selected="true"' : ""}>${tituloTexto(c.nombre)}</li>`).join("");
  if(!comboRepartidorFormListo){
    comboRepartidorFormListo = true;
    crearComboGenerico("colecta-repartidor-combo", (valor)=>{ repartidorSeleccionadoForm = Number(valor) || null; });
  }
}

function poblarComboTiendaColecta(didActual){
  const wrap = document.getElementById("colecta-tienda-combo-wrap");
  const clientes = obtenerAdminClientesData().filter(c => c.habilitado);
  const clienteActual = didActual ? clientes.find(c => c.did === didActual) : null;
  tiendaSeleccionadaAlta = didActual || null;
  wrap.innerHTML = `
    <div class="combo-filtro" id="colecta-tienda-combo">
      <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">${clienteActual ? tituloTexto(nombreCliente(clienteActual)) : "— Elegir —"}</button>
      <ul class="combo-filtro-lista" role="listbox" hidden>
        ${clientes.map(c => `<li data-valor="${c.did}" ${c.did === didActual ? 'aria-selected="true"' : ""}>${tituloTexto(nombreCliente(c))}</li>`).join("")}
      </ul>
    </div>
  `;
  crearComboGenerico("colecta-tienda-combo", (valor)=>{
    tiendaSeleccionadaAlta = Number(valor) || null;
    poblarComboSucursalColecta(tiendaSeleccionadaAlta, null);
  });
}

async function abrirFormColecta(fila){
  colectaEditandoId = fila ? fila.id : null;
  document.getElementById("modal-colecta-form-titulo").textContent = fila ? "Editar colecta" : "Agregar Colecta";

  const wrapTienda = document.getElementById("colecta-tienda-wrap");
  const comboTiendaBtn = () => wrapTienda.querySelector(".combo-filtro-btn");
  if(fila){
    tiendaSeleccionadaAlta = fila.did_cliente;
    poblarComboTiendaColecta(fila.did_cliente);
    // No se reasigna de tienda al editar — mismo campo visible (pedido
    // "campos similares"), pero deshabilitado.
    const btn = comboTiendaBtn();
    if(btn){ btn.disabled = true; btn.style.opacity = "0.6"; btn.style.cursor = "not-allowed"; }
  } else {
    poblarComboTiendaColecta(null);
  }

  await poblarComboSucursalColecta(fila ? fila.did_cliente : null, fila ? fila.sucursal_id : null);
  document.getElementById("colecta-hora-form").value = fila ? (fila.hora ? fila.hora.slice(0, 5) : "") : "";
  document.getElementById("colecta-refuerzo").checked = fila ? !!fila.refuerzo : false;
  document.getElementById("colecta-escaneo-en-sitio").checked = fila ? !!fila.escaneo_en_sitio : false;

  const diasSeleccionados = new Set((fila && fila.dias ? fila.dias.split(",") : []).map(s => s.trim()).filter(Boolean));
  const diasCombo = document.getElementById("colecta-dias-combo");
  diasCombo.dataset.valorActual = [...diasSeleccionados].join(", ");
  diasCombo.querySelector(".combo-filtro-btn").textContent = diasSeleccionados.size ? [...diasSeleccionados].join(", ") : "Elegir…";
  diasCombo.querySelectorAll("input[type=checkbox]").forEach(chk => { chk.checked = diasSeleccionados.has(chk.value); });

  poblarComboRepartidorColecta(fila && fila.asignacion ? fila.asignacion.chofer_id : null);
  document.getElementById("colecta-precio").value = fila && fila.asignacion ? fila.asignacion.precio : "";

  document.getElementById("modal-colecta-form").hidden = false;
}

document.getElementById("colecta-dias-opciones").innerHTML = DIAS_SEMANA
  .map(d => `<label class="check-columna"><input type="checkbox" value="${d}" /> ${d}</label>`).join("");
crearMultiSelectGenerico("colecta-dias-combo");

document.getElementById("btn-agregar-colecta-planificacion").addEventListener("click", ()=> abrirFormColecta(null));
document.getElementById("btn-cancelar-colecta-form").addEventListener("click", ()=>{
  document.getElementById("modal-colecta-form").hidden = true;
});
document.getElementById("modal-colecta-form").addEventListener("click", (e)=>{
  if(e.target.id === "modal-colecta-form") document.getElementById("modal-colecta-form").hidden = true;
});
document.getElementById("btn-guardar-colecta-form").addEventListener("click", async ()=>{
  if(!colectaEditandoId && !tiendaSeleccionadaAlta){ await mostrarAviso("Elegí una tienda."); return; }
  if(!sucursalSeleccionadaForm){ await mostrarAviso("Elegí una sucursal (si la tienda no tiene ninguna cargada, agregala primero desde Configuración · Clientes)."); return; }
  const sucursal = sucursalesFormCache.find(s => s.id === sucursalSeleccionadaForm);
  if(!sucursal) return;

  const choferId = repartidorSeleccionadoForm;
  const precioStr = document.getElementById("colecta-precio").value;
  if(choferId && precioStr === ""){ await mostrarAviso("Cargá el precio del repartidor elegido."); return; }
  const precio = precioStr === "" ? null : parseFloat(precioStr);
  if(choferId && !(precio >= 0)){ await mostrarAviso("El precio no es válido."); return; }

  // Pedido 2026-12-18: la dirección/localidad/lat/lng ya no se tipean acá
  // -- se copian como snapshot desde la Sucursal elegida (mismo criterio
  // que colectas_diarias congelando datos de clientes_colectas). Corregir
  // una dirección mal ubicada se hace en la Sucursal (Configuración ·
  // Clientes), no por colecta.
  const payload = {
    sucursal_id: sucursal.id,
    direccion: sucursal.direccion,
    localidad: sucursal.localidad,
    latitud: sucursal.latitud,
    longitud: sucursal.longitud,
    dias: document.getElementById("colecta-dias-combo").dataset.valorActual || null,
    hora: document.getElementById("colecta-hora-form").value || null,
    refuerzo: document.getElementById("colecta-refuerzo").checked,
    // Pedido 2026-12-18: Mix Store (y potencialmente otras tiendas de
    // alto volumen) no hace escanear el retiro al chofer asignado, sino
    // a una persona fija en el local que escanea todos los pedidos que
    // van saliendo -- ahí `envios.chofer_lightdata_id` nunca va a
    // coincidir con el chofer de la colecta, así que "Colectado" no debe
    // exigir ese cruce para estas tiendas (ver `colectas-seguimiento.js`).
    escaneo_en_sitio: document.getElementById("colecta-escaneo-en-sitio").checked,
  };
  if(!colectaEditandoId) payload.did_cliente = tiendaSeleccionadaAlta; // no se reasigna de tienda al editar

  const btn = document.getElementById("btn-guardar-colecta-form");
  btn.disabled = true;
  try {
    const resultado = colectaEditandoId
      ? await sb.from("clientes_colectas").update(payload).eq("id", colectaEditandoId)
          .select("id,did_cliente,sucursal_id,direccion,localidad,dias,hora,refuerzo,escaneo_en_sitio,latitud,longitud,lightdata_clientes(nombre_fantasia,codigo,habilitado)").single()
      : await sb.from("clientes_colectas").insert(payload)
          .select("id,did_cliente,sucursal_id,direccion,localidad,dias,hora,refuerzo,escaneo_en_sitio,latitud,longitud,lightdata_clientes(nombre_fantasia,codigo,habilitado)").single();
    if(resultado.error){ console.error("Error guardando clientes_colectas:", resultado.error); await mostrarAviso("No se pudo guardar."); return; }

    const idGuardado = colectaEditandoId || resultado.data.id;
    const asigPrevia = colectaEditandoId ? (colectasData.find(f => f.id === colectaEditandoId) || {}).asignacion || null : null;
    const { ok: okAsignacion, asignacion: asignacionFinal } = await guardarAsignacion(idGuardado, asigPrevia, choferId, precio);
    if(!okAsignacion){ await mostrarAviso("La dirección se guardó, pero no se pudo guardar el chofer/precio (¿ese chofer ya estaba asignado a esta colecta?)."); }

    const fila = { ...resultado.data, asignacion: asignacionFinal };
    if(colectaEditandoId){
      const idx = colectasData.findIndex(f => f.id === colectaEditandoId);
      if(idx !== -1) colectasData[idx] = fila;
    } else if(fila.lightdata_clientes && fila.lightdata_clientes.habilitado) {
      colectasData.push(fila);
    }
    render();
    document.getElementById("modal-colecta-form").hidden = true;
  } finally {
    btn.disabled = false;
  }
});

// ----- "Generar mensajes" (pedido 2026-12-18): arma el texto que hoy se
// escribe a mano por WhatsApp para avisarle a cada repartidor sus colectas
// del día. El teléfono se carga en Configuración · Repartidores (es un dato
// del chofer, no de Colectas) -- si está cargado, un botón abre WhatsApp con
// el mensaje ya escrito (wa.me, gratis, el repartidor igual toca "Enviar");
// sin teléfono, el único camino es copiar y pegar. Un envío sin que nadie
// toque nada necesitaría WhatsApp Business API o un servicio pago (Twilio) --
// no es parte de este alcance.
let mensajesColectasListo = false;
// Pedido 2026-12-18: el mensaje mandaba TODAS las colectas del día en una
// sola lista plana -- un chofer con colectas a las 10:00 y a las 13:00
// podía malinterpretar que hace la ronda completa y recién después
// descarga todo en depósito, en vez de volver entre tanda y tanda. Se
// agrupan las colectas en "tandas" quebrando donde hay un salto de 2+
// horas entre una y la siguiente (umbral ajustable) -- con 1 sola tanda
// el mensaje queda exactamente igual que antes; con 2+ se numeran y se
// agrega un aviso explícito de volver a depósito entre tandas.
const MINUTOS_SALTO_TANDA = 120;

function minutosDeHoraTexto(horaTexto){
  if(!horaTexto) return null;
  const [h, m] = horaTexto.split(":").map(Number);
  return h * 60 + m;
}

function agruparEnTandas(colectasDelChofer){
  const ordenadas = colectasDelChofer.slice().sort((a, b) => (a.hora || "99:99").localeCompare(b.hora || "99:99"));
  const tandas = [];
  ordenadas.forEach(f => {
    const minutos = minutosDeHoraTexto(f.hora);
    const ultima = tandas[tandas.length - 1];
    const nuevaTanda = !ultima || ultima.finMin == null || minutos == null || (minutos - ultima.finMin) >= MINUTOS_SALTO_TANDA;
    if(nuevaTanda) tandas.push({ items: [], finMin: null });
    tandas[tandas.length - 1].items.push(f);
    if(minutos != null) tandas[tandas.length - 1].finMin = minutos;
  });
  return tandas;
}

function lineaColecta(f){
  const hora = f.hora ? f.hora.slice(0, 5) : "Sin hora";
  const tienda = tituloTexto(nombreCliente(f.lightdata_clientes || {})) || "—";
  return `• ${hora} — ${tienda} — ${tituloTexto(f.direccion)}${f.refuerzo ? " (REFUERZO)" : ""}`;
}

function textoMensajeChofer(nombreChofer, colectasDelChofer){
  const tandas = agruparEnTandas(colectasDelChofer);
  const cuerpo = tandas.length > 1
    ? tandas.map((t, i) => `Tanda ${i + 1}:\n${t.items.map(lineaColecta).join("\n")}`).join("\n\n")
    : tandas[0].items.map(lineaColecta).join("\n");
  const aviso = tandas.length > 1
    ? "\n\nImportante: son tandas separadas por horario — descargá en depósito la tanda anterior antes de salir a la siguiente, no las traigas todas juntas al final."
    : "";
  return `Hola ${tituloTexto(nombreChofer)}! Estas son tus colectas asignadas:\n\n${cuerpo}${aviso}`;
}

function tarjetaMensajeChofer(g, i, enviadoEn){
  const texto = textoMensajeChofer(g.nombre, g.colectas);
  const botonEnvio = g.telefono
    ? `<button type="button" class="btn-icono-chico btn-whatsapp-mensaje-colecta" data-idx="${i}" data-chofer-id="${g.choferId}" title="Enviar por WhatsApp" style="color:#25D366;">${SVG_WHATSAPP}</button>`
    : `<span class="sin-datos" style="font-size:12px;" title="Cargá el teléfono en Configuración · Repartidores para poder enviarlo con un toque">Sin teléfono cargado</span>`;
  const estadoEnvio = enviadoEn
    ? `<span class="badge-inactivo" style="background:#e6f7ec; color:#1f7a42;" title="${new Date(enviadoEn).toLocaleString("es-AR")}"><i data-lucide="check-circle-2" style="width:12px;height:12px;vertical-align:-2px;"></i> Enviado ${new Date(enviadoEn).toLocaleTimeString("es-AR", {hour:"2-digit", minute:"2-digit"})}</span>`
    : "";
  return `
    <div class="card" style="padding:12px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; gap:8px; flex-wrap:wrap;">
        <strong>${tituloTexto(g.nombre)} (${g.colectas.length}) ${estadoEnvio}</strong>
        <div style="display:flex; gap:8px; align-items:center;">
          ${botonEnvio}
          <button type="button" class="btn-filtrar btn-copiar-mensaje-colecta" data-idx="${i}"><i data-lucide="copy"></i>Copiar</button>
        </div>
      </div>
      <textarea class="cel-input" rows="${g.colectas.length + 2}" readonly style="width:100%; font-family:inherit; resize:vertical;">${texto}</textarea>
    </div>`;
}

async function renderMensajesColectas(){
  const cont = document.getElementById("mensajes-colectas-lista");
  const porChofer = new Map(); // chofer_id -> { choferId, nombre, telefono, colectas: [] }
  colectasData.forEach(f => {
    if(!f.asignacion) return;
    const id = f.asignacion.chofer_id;
    if(!porChofer.has(id)) porChofer.set(id, { choferId: id, nombre: f.asignacion.choferes_roster.nombre, telefono: f.asignacion.choferes_roster.telefono, colectas: [] });
    porChofer.get(id).colectas.push(f);
  });
  if(!porChofer.size){
    cont.innerHTML = `<div class="sin-datos">Ningún repartidor tiene colectas asignadas.</div>`;
    return;
  }
  const grupos = [...porChofer.values()].sort((a, b) => a.nombre.localeCompare(b.nombre));
  const hoy = fechaART(0);
  const { data: enviados } = await sb.from("colectas_mensajes_enviados").select("chofer_id,enviado_en").eq("fecha", hoy);
  const enviadoPorChofer = new Map((enviados || []).map(e => [e.chofer_id, e.enviado_en]));

  cont.innerHTML = grupos.map((g, i) => tarjetaMensajeChofer(g, i, enviadoPorChofer.get(g.choferId))).join("");
  lucide.createIcons();

  cont.querySelectorAll(".btn-copiar-mensaje-colecta").forEach((btn, i) => {
    btn.addEventListener("click", async ()=>{
      await navigator.clipboard.writeText(cont.querySelectorAll("textarea")[i].value);
      const original = btn.innerHTML;
      btn.innerHTML = `<i data-lucide="check"></i>Copiado`;
      lucide.createIcons();
      setTimeout(()=>{ btn.innerHTML = original; lucide.createIcons(); }, 1500);
    });
  });
  // Ventana con nombre fijo: reutiliza la misma pestaña en cada clic en vez
  // de abrir una nueva cada vez (pedido 2026-12-18 -- antes con un <a
  // target="_blank"> cada envío pedía abrir otra pestaña más aunque
  // WhatsApp Web ya estuviera abierto).
  cont.querySelectorAll(".btn-whatsapp-mensaje-colecta").forEach((btn) => {
    btn.addEventListener("click", async ()=>{
      const choferId = Number(btn.dataset.choferId);
      const g = grupos.find(x => x.choferId === choferId);
      if(!g) return;
      const texto = textoMensajeChofer(g.nombre, g.colectas);
      window.open(`https://wa.me/${g.telefono}?text=${encodeURIComponent(texto)}`, "colectas_whatsapp_envio");
      await sb.from("colectas_mensajes_enviados").upsert({ chofer_id: choferId, fecha: hoy, enviado_en: new Date().toISOString() }, { onConflict: "chofer_id,fecha" });
      renderMensajesColectas();
    });
  });
}

function inicializarMensajesColectas(){
  if(mensajesColectasListo) return;
  mensajesColectasListo = true;
  document.getElementById("btn-generar-mensajes-colectas").addEventListener("click", ()=>{
    renderMensajesColectas();
    document.getElementById("modal-mensajes-colectas").hidden = false;
  });
  document.getElementById("btn-cerrar-mensajes-colectas").addEventListener("click", ()=>{
    document.getElementById("modal-mensajes-colectas").hidden = true;
  });
  document.getElementById("modal-mensajes-colectas").addEventListener("click", (e)=>{
    if(e.target.id === "modal-mensajes-colectas") document.getElementById("modal-mensajes-colectas").hidden = true;
  });
}
