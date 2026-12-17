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

// ----- Geocoding en el momento de guardar (pedido 2026-12-17): antes la
// única forma de detectar una dirección que el mapa de Seguimiento no iba
// a poder ubicar era correr `scripts/geocodificar_colectas.py` a mano y
// mirar la lista de "sin resultado" -- ahora se intenta geocodificar la
// dirección ACÁ MISMO, al guardar, para avisar al toque si hace falta
// corregirla (en vez de enterarse días después). Misma lógica y mismo
// caso real resuelto que el script de Python (ver ahí el detalle de por
// qué hace falta el filtro de país + la caja de Buenos Aires): sin esto,
// Nominatim puede devolver una calle homónima en otra ciudad/provincia.
const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const BUENOS_AIRES_BBOX = { lat_min: -36.8, lat_max: -33.0, lon_min: -61.5, lon_max: -57.0 };

function dentroDeBuenosAires(lat, lon){
  return lat >= BUENOS_AIRES_BBOX.lat_min && lat <= BUENOS_AIRES_BBOX.lat_max
    && lon >= BUENOS_AIRES_BBOX.lon_min && lon <= BUENOS_AIRES_BBOX.lon_max;
}

async function geocodificarDireccion(direccion, localidad){
  const consulta = localidad ? `${direccion}, ${localidad}` : direccion;
  const params = new URLSearchParams({ q: `${consulta}, Argentina`, format: "json", limit: "5", countrycodes: "ar" });
  try {
    const resp = await fetch(`${NOMINATIM_URL}?${params}`);
    if(!resp.ok) return null;
    const resultados = await resp.json();
    for(const r of resultados){
      const lat = parseFloat(r.lat), lon = parseFloat(r.lon);
      if(dentroDeBuenosAires(lat, lon)) return { lat, lon };
    }
  } catch(e){
    console.error("Error geocodificando dirección:", e);
  }
  return null;
}

let colectasData = []; // clientes_colectas activas (de tiendas habilitadas) + su única asignación activa (si tiene)
let busqueda = "";
let colectaEditandoId = null; // null = alta nueva
let tiendaSeleccionadaAlta = null; // did elegido en el combo de Tienda (solo alta)
let filtros = { tienda: "", localidad: "", chofer: "" };
let orden = { key: "", dir: "asc" };

export async function cargarColectasPlanificacion(){
  await Promise.all([cargarAdminClientes(), cargarChoferesActivos()]);
  await cargarColectas();
  inicializarFiltrosColectasPlanificacion();
}

async function cargarColectas(){
  const tbody = document.getElementById("tabla-colectas-planificacion");
  tbody.innerHTML = `<tr><td colspan="8" class="sin-datos">Cargando…</td></tr>`;

  const { data, error } = await sb.from("clientes_colectas")
    .select("id,did_cliente,direccion,localidad,dias,hora,refuerzo,latitud,longitud,lightdata_clientes(nombre_fantasia,codigo,habilitado)")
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
      .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre)")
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
    return `
    <tr data-id="${f.id}">
      <td class="celda-texto-solo" title="${nombreTienda}">${nombreTienda || "—"}</td>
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
      .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre)").single();
    if(error){ console.error("Error actualizando colectas_asignacion:", error); return { ok: false, asignacion: asigActual }; }
    return { ok: true, asignacion: data };
  }
  const { data, error } = await sb.from("colectas_asignacion")
    .insert({ clientes_colectas_id: colectaId, chofer_id: choferId, precio })
    .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre)").single();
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
  crearComboGenerico("colecta-tienda-combo", (valor)=>{ tiendaSeleccionadaAlta = Number(valor) || null; });
}

function poblarComboRepartidorColecta(choferIdActual){
  const sel = document.getElementById("colecta-repartidor");
  const opciones = obtenerChoferesActivos();
  sel.innerHTML = `<option value="">— Sin asignar —</option>` +
    opciones.map(c => `<option value="${c.id}" ${choferIdActual === c.id ? "selected" : ""}>${tituloTexto(c.nombre)}</option>`).join("");
}

function abrirFormColecta(fila){
  colectaEditandoId = fila ? fila.id : null;
  document.getElementById("modal-colecta-form-titulo").textContent = fila ? "Editar colecta" : "Agregar Colecta";
  document.getElementById("colecta-direccion-estado-mapa").textContent = "";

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

  document.getElementById("colecta-direccion").value = fila ? fila.direccion : "";
  document.getElementById("colecta-localidad").value = fila ? (fila.localidad || "") : "";
  document.getElementById("colecta-hora-form").value = fila ? (fila.hora ? fila.hora.slice(0, 5) : "") : "";
  document.getElementById("colecta-refuerzo").checked = fila ? !!fila.refuerzo : false;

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
  const direccion = document.getElementById("colecta-direccion").value.trim();
  if(!colectaEditandoId && !tiendaSeleccionadaAlta){ await mostrarAviso("Elegí una tienda."); return; }
  if(!direccion){ await mostrarAviso("La dirección es obligatoria."); return; }

  const choferId = Number(document.getElementById("colecta-repartidor").value) || null;
  const precioStr = document.getElementById("colecta-precio").value;
  if(choferId && precioStr === ""){ await mostrarAviso("Cargá el precio del repartidor elegido."); return; }
  const precio = precioStr === "" ? null : parseFloat(precioStr);
  if(choferId && !(precio >= 0)){ await mostrarAviso("El precio no es válido."); return; }

  const localidad = document.getElementById("colecta-localidad").value.trim() || null;
  const payload = {
    direccion,
    localidad,
    dias: document.getElementById("colecta-dias-combo").dataset.valorActual || null,
    hora: document.getElementById("colecta-hora-form").value || null,
    refuerzo: document.getElementById("colecta-refuerzo").checked,
  };
  if(!colectaEditandoId) payload.did_cliente = tiendaSeleccionadaAlta; // no se reasigna de tienda al editar

  const btn = document.getElementById("btn-guardar-colecta-form");
  const estadoMapa = document.getElementById("colecta-direccion-estado-mapa");
  btn.disabled = true;
  try {
    // Geocodificar al guardar (pedido 2026-12-17) -- solo si la
    // dirección/localidad cambió (o es alta nueva), para no pegarle a
    // Nominatim en cada edición de hora/chofer/precio sin motivo.
    const filaPrevia = colectaEditandoId ? colectasData.find(f => f.id === colectaEditandoId) : null;
    const direccionCambio = !filaPrevia || filaPrevia.direccion !== direccion || (filaPrevia.localidad || null) !== localidad;
    if(direccionCambio){
      estadoMapa.textContent = "Verificando ubicación en el mapa…";
      const ubicacion = await geocodificarDireccion(direccion, localidad);
      payload.latitud = ubicacion ? ubicacion.lat : null;
      payload.longitud = ubicacion ? ubicacion.lon : null;
      estadoMapa.textContent = ubicacion
        ? "✓ Ubicada en el mapa."
        : "⚠ No pudimos ubicar esta dirección en el mapa (se guarda igual, pero sin pin en Seguimiento hasta corregirla).";
    } else {
      estadoMapa.textContent = "";
    }
    const resultado = colectaEditandoId
      ? await sb.from("clientes_colectas").update(payload).eq("id", colectaEditandoId)
          .select("id,did_cliente,direccion,localidad,dias,hora,refuerzo,latitud,longitud,lightdata_clientes(nombre_fantasia,codigo,habilitado)").single()
      : await sb.from("clientes_colectas").insert(payload)
          .select("id,did_cliente,direccion,localidad,dias,hora,refuerzo,latitud,longitud,lightdata_clientes(nombre_fantasia,codigo,habilitado)").single();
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
