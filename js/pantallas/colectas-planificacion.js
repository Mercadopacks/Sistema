// Módulo Colectas (pedido 2026-12-09/10, rediseño 2026-12-15): submenú
// "Planificación" — una sola grilla con TODAS las direcciones/turnos de
// colecta de las tiendas activas, donde se carga la dirección y se asigna
// chofer + horario sin saltar de pantalla. Antes esto vivía repartido en 2
// lugares (modal "Dirección y colecta" en Configuración > Clientes, con un
// SEGUNDO modal anidado adentro para asignar repartidores) — se unificó
// todo acá por pedido explícito del usuario (2026-12-15): ni la carga
// tenía que depender de otra pantalla, ni puede haber modal sobre modal
// (regla de diseño). `clientes.js` ya no tiene nada de colectas.
//
// Regla de "cargar rápido y fácil": Chofer/Precio/Hora son inputs
// editables DIRECTO en la fila (excepción explícita a "nunca inline
// editable", mismo criterio que Asistencia/Seguimiento de Colectas — acá
// el volumen de colectas por tienda es chico y se cargan de a una, no por
// lote, así que el ida-y-vuelta de un modal por cada campo sería más lento
// que el beneficio de un ABM clásico). El caso raro de VARIOS choferes en
// la misma colecta (precio distinto cada uno) sigue teniendo su propio
// modal (`colectas-asignacion.js`), pero se abre SIEMPRE directo desde
// esta grilla (nunca desde otro modal).
import { sb } from "../core/supabase.js";
import { tituloTexto } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { crearComboGenerico, crearMultiSelectGenerico } from "../ui/combos.js";
import { abmTurnos } from "../admin/abm-turnos.js";
import { cargarAdminClientes, obtenerAdminClientesData } from "../admin/clientes.js";
import { nombreCliente } from "../core/catalogos.js";
import { abrirAsignacionColecta, cargarChoferesActivos, obtenerChoferesActivos } from "../admin/colectas-asignacion.js";

let colectasData = []; // clientes_colectas activas (de tiendas habilitadas) + asignaciones activas embebidas
let busqueda = "";
let colectaEditandoId = null; // null = alta nueva
let tiendaSeleccionadaAlta = null; // did elegido en el combo de Tienda (solo alta)

export async function cargarColectasPlanificacion(){
  await Promise.all([cargarAdminClientes(), cargarChoferesActivos()]);
  await cargarColectas();
}

async function cargarColectas(){
  const tbody = document.getElementById("tabla-colectas-planificacion");
  tbody.innerHTML = `<tr><td colspan="9" class="sin-datos">Cargando…</td></tr>`;

  const { data, error } = await sb.from("clientes_colectas")
    .select("id,did_cliente,direccion,localidad,turno,dias,hora,refuerzo,observaciones,lightdata_clientes(nombre_fantasia,codigo,habilitado)")
    .eq("activo", true)
    .order("direccion");
  if(error){
    console.error("Error cargando clientes_colectas:", error);
    tbody.innerHTML = `<tr><td colspan="9" class="sin-datos">Error cargando los datos. <button type="button" class="btn-filtrar" id="btn-reintentar-colectas-planificacion">Reintentar</button></td></tr>`;
    document.getElementById("btn-reintentar-colectas-planificacion").addEventListener("click", cargarColectas);
    return;
  }
  // Solo tiendas activas (habilitado=true) — pedido explícito del usuario.
  const filas = (data || []).filter(f => f.lightdata_clientes && f.lightdata_clientes.habilitado);

  let asignacionesPorColecta = {};
  const ids = filas.map(f => f.id);
  if(ids.length){
    const { data: asigs, error: errAsig } = await sb.from("colectas_asignacion")
      .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre)")
      .eq("activo", true).in("clientes_colectas_id", ids);
    if(errAsig) console.error("Error cargando colectas_asignacion:", errAsig);
    (asigs || []).forEach(a => {
      (asignacionesPorColecta[a.clientes_colectas_id] = asignacionesPorColecta[a.clientes_colectas_id] || []).push(a);
    });
  }
  colectasData = filas.map(f => ({ ...f, asignaciones: asignacionesPorColecta[f.id] || [] }));
  render();
}

function render(){
  const tbody = document.getElementById("tabla-colectas-planificacion");
  const q = busqueda;
  let filas = colectasData;
  if(q){
    filas = filas.filter(f =>
      ((f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "").toLowerCase().includes(q) ||
      ((f.lightdata_clientes && f.lightdata_clientes.codigo) || "").toLowerCase().includes(q) ||
      (f.direccion || "").toLowerCase().includes(q)
    );
  }
  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="9" class="sin-datos">Sin direcciones de colecta cargadas para tiendas activas.</td></tr>`;
    return;
  }
  const opcionesChofer = obtenerChoferesActivos();
  tbody.innerHTML = filas.map(f => {
    const asigs = f.asignaciones;
    const unaSola = asigs.length <= 1;
    const asigActual = asigs[0];
    const celdaChofer = unaSola
      ? `<select class="cel-input fila-colecta-chofer" data-id="${f.id}">
          <option value="">— Sin asignar —</option>
          ${opcionesChofer.map(c => `<option value="${c.id}" ${asigActual && asigActual.chofer_id === c.id ? "selected" : ""}>${tituloTexto(c.nombre)}</option>`).join("")}
        </select>`
      : `<span class="texto-muted">Varios (${asigs.length})</span>`;
    const celdaPrecio = unaSola
      ? `<input type="number" min="0" step="0.01" class="cel-input fila-colecta-precio" data-id="${f.id}" value="${asigActual ? asigActual.precio : ""}" placeholder="$" />`
      : `<span class="texto-muted">—</span>`;
    const nombreTienda = tituloTexto((f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "");
    const direccion = tituloTexto(f.direccion);
    return `
    <tr data-id="${f.id}">
      <td>${(f.lightdata_clientes && f.lightdata_clientes.codigo) || "—"}</td>
      <td class="celda-texto-solo" title="${nombreTienda}">${nombreTienda || "—"}</td>
      <td class="celda-texto-solo" title="${direccion}">${direccion}</td>
      <td>${tituloTexto(f.turno) || "—"}</td>
      <td class="celda-texto-solo" title="${tituloTexto(f.dias) || ""}">${tituloTexto(f.dias) || "—"}</td>
      <td><input type="time" class="cel-input fila-colecta-hora" data-id="${f.id}" value="${f.hora ? f.hora.slice(0, 5) : ""}" /></td>
      <td>${celdaChofer}</td>
      <td>${celdaPrecio}</td>
      <td class="col-opciones">
        <span class="opciones-fila">
          <button type="button" class="btn-icono-chico ver-repartidores-colecta" data-id="${f.id}" title="Repartidores asignados"><i data-lucide="users"></i></button>
          <button type="button" class="btn-icono-chico editar-colecta" data-id="${f.id}" title="Editar dirección"><i data-lucide="pencil"></i></button>
          <button type="button" class="btn-icono-chico borrar-colecta" data-id="${f.id}" title="Borrar"><i data-lucide="trash-2"></i></button>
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

// ----- Asignación rápida de chofer/precio desde la grilla (caso de UN
// solo chofer — si ya hay varios, la fila muestra "Varios (N)" y no tiene
// estos inputs, ver render()). -----
async function guardarAsignacionRapida(colectaId){
  const fila = colectasData.find(f => f.id === colectaId);
  if(!fila || fila.asignaciones.length > 1) return;
  const tr = document.querySelector(`#tabla-colectas-planificacion tr[data-id="${colectaId}"]`);
  const selChofer = tr.querySelector(".fila-colecta-chofer");
  const inpPrecio = tr.querySelector(".fila-colecta-precio");
  const choferId = Number(selChofer.value) || null;
  const precio = inpPrecio.value === "" ? null : parseFloat(inpPrecio.value);
  const asigActual = fila.asignaciones[0];

  if(!choferId){
    // Se desasignó: si había una activa, se da de baja.
    if(asigActual){
      const { error } = await sb.from("colectas_asignacion").update({ activo: false }).eq("id", asigActual.id);
      if(error){ console.error(error); await mostrarAviso("No se pudo quitar el chofer."); return; }
      fila.asignaciones = [];
      inpPrecio.value = "";
    }
    return;
  }
  if(precio === null || !(precio >= 0)){
    // Chofer elegido pero todavía sin precio cargado — se espera a que lo
    // complete (no se guarda a medias, `precio` es obligatorio en la base).
    // OJO: `null >= 0` da `true` en JS (null se castea a 0) — hay que
    // cortar el caso "vacío" ANTES de esa comparación, si no un precio
    // sin cargar pasaba el chequeo e intentaba insertar `precio: null`
    // (viola el `not null` de la columna).
    inpPrecio.focus();
    return;
  }
  if(asigActual){
    if(asigActual.chofer_id === choferId && Number(asigActual.precio) === precio) return;
    const { data, error } = await sb.from("colectas_asignacion")
      .update({ chofer_id: choferId, precio }).eq("id", asigActual.id)
      .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre)").single();
    if(error){ console.error("Error actualizando colectas_asignacion:", error); await mostrarAviso("No se pudo guardar (¿ese chofer ya estaba asignado a esta colecta?)."); return; }
    fila.asignaciones = [data];
  } else {
    const { data, error } = await sb.from("colectas_asignacion")
      .insert({ clientes_colectas_id: colectaId, chofer_id: choferId, precio })
      .select("id,clientes_colectas_id,chofer_id,precio,choferes_roster(nombre)").single();
    if(error){ console.error("Error creando colectas_asignacion:", error); await mostrarAviso("No se pudo guardar (¿ese chofer ya estaba asignado a esta colecta?)."); return; }
    fila.asignaciones = [data];
  }
}

document.getElementById("tabla-colectas-planificacion").addEventListener("change", async (e)=>{
  const inputHora = e.target.closest(".fila-colecta-hora");
  if(inputHora){
    const id = Number(inputHora.dataset.id);
    const { error } = await sb.from("clientes_colectas").update({ hora: inputHora.value || null }).eq("id", id);
    if(error){ console.error(error); await mostrarAviso("No se pudo guardar el horario."); return; }
    const fila = colectasData.find(f => f.id === id);
    if(fila) fila.hora = inputHora.value || null;
    return;
  }
  const selChofer = e.target.closest(".fila-colecta-chofer");
  if(selChofer){ await guardarAsignacionRapida(Number(selChofer.dataset.id)); return; }
  const inpPrecio = e.target.closest(".fila-colecta-precio");
  if(inpPrecio){ await guardarAsignacionRapida(Number(inpPrecio.dataset.id)); }
});

document.getElementById("tabla-colectas-planificacion").addEventListener("click", async (e)=>{
  const btnVer = e.target.closest(".ver-repartidores-colecta");
  const btnEditar = e.target.closest(".editar-colecta");
  const btnBorrar = e.target.closest(".borrar-colecta");
  if(btnVer){
    const id = Number(btnVer.dataset.id);
    const fila = colectasData.find(f => f.id === id);
    if(!fila) return;
    const nombreTienda = tituloTexto((fila.lightdata_clientes && fila.lightdata_clientes.nombre_fantasia) || "");
    await abrirAsignacionColecta(id, `${nombreTienda} — ${tituloTexto(fila.direccion)}${fila.turno ? " — " + tituloTexto(fila.turno) : ""}`, cargarColectas);
  }
  if(btnEditar){
    const fila = colectasData.find(f => f.id === Number(btnEditar.dataset.id));
    if(fila) abrirFormColecta(fila);
  }
  if(btnBorrar) await borrarColecta(Number(btnBorrar.dataset.id));
});

async function borrarColecta(id){
  if(!(await mostrarConfirmacion("¿Borrar esta dirección/colecta? No se puede deshacer."))) return;
  const { error } = await sb.from("clientes_colectas").delete().eq("id", id);
  if(error){ console.error(error); await mostrarAviso("No se pudo borrar."); return; }
  colectasData = colectasData.filter(f => f.id !== id);
  render();
}

// ----- Alta/edición de la dirección/turno/días (modal propio, SIN
// anidar — se abre siempre directo desde la grilla, nunca desde otro
// modal) -----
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

function abrirFormColecta(fila){
  colectaEditandoId = fila ? fila.id : null;
  document.getElementById("modal-colecta-form-titulo").textContent = fila ? "Editar dirección/colecta" : "Agregar dirección/colecta";

  const wrapTienda = document.getElementById("colecta-tienda-wrap");
  if(fila){
    wrapTienda.hidden = true;
    tiendaSeleccionadaAlta = fila.did_cliente;
  } else {
    wrapTienda.hidden = false;
    poblarComboTiendaColecta(null);
  }

  document.getElementById("colecta-direccion").value = fila ? fila.direccion : "";
  document.getElementById("colecta-localidad").value = fila ? (fila.localidad || "") : "";

  const turnoSel = document.getElementById("colecta-turno");
  const turnoActual = fila ? (fila.turno || "") : "";
  turnoSel.innerHTML = `<option value="">— Sin turno —</option>` + abmTurnos.obtenerActivos()
    .map(h => `<option value="${h}" ${h === turnoActual ? "selected" : ""}>${h}</option>`).join("")
    + (turnoActual && !abmTurnos.obtenerActivos().includes(turnoActual) ? `<option value="${turnoActual}" selected>${turnoActual}</option>` : "");

  const diasSeleccionados = new Set((fila && fila.dias ? fila.dias.split(",") : []).map(s => s.trim()).filter(Boolean));
  const diasCombo = document.getElementById("colecta-dias-combo");
  diasCombo.dataset.valorActual = [...diasSeleccionados].join(", ");
  diasCombo.querySelector(".combo-filtro-btn").textContent = diasSeleccionados.size ? [...diasSeleccionados].join(", ") : "Elegir…";
  diasCombo.querySelectorAll("input[type=checkbox]").forEach(chk => { chk.checked = diasSeleccionados.has(chk.value); });

  document.getElementById("colecta-hora-form").value = fila ? (fila.hora ? fila.hora.slice(0, 5) : "") : "";
  document.getElementById("colecta-refuerzo").checked = fila ? !!fila.refuerzo : false;
  document.getElementById("colecta-observaciones").value = fila ? (fila.observaciones || "") : "";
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
  const payload = {
    did_cliente: tiendaSeleccionadaAlta,
    direccion,
    localidad: document.getElementById("colecta-localidad").value.trim() || null,
    turno: document.getElementById("colecta-turno").value || null,
    dias: document.getElementById("colecta-dias-combo").dataset.valorActual || null,
    hora: document.getElementById("colecta-hora-form").value || null,
    refuerzo: document.getElementById("colecta-refuerzo").checked,
    observaciones: document.getElementById("colecta-observaciones").value.trim() || null,
  };
  if(colectaEditandoId) delete payload.did_cliente; // no se reasigna de tienda al editar

  const btn = document.getElementById("btn-guardar-colecta-form");
  btn.disabled = true;
  try {
    const resultado = colectaEditandoId
      ? await sb.from("clientes_colectas").update(payload).eq("id", colectaEditandoId)
          .select("id,did_cliente,direccion,localidad,turno,dias,hora,refuerzo,observaciones,lightdata_clientes(nombre_fantasia,codigo,habilitado)").single()
      : await sb.from("clientes_colectas").insert(payload)
          .select("id,did_cliente,direccion,localidad,turno,dias,hora,refuerzo,observaciones,lightdata_clientes(nombre_fantasia,codigo,habilitado)").single();
    if(resultado.error){ console.error("Error guardando clientes_colectas:", resultado.error); await mostrarAviso("No se pudo guardar."); return; }
    const fila = { ...resultado.data, asignaciones: colectaEditandoId ? (colectasData.find(f => f.id === colectaEditandoId) || {}).asignaciones || [] : [] };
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
