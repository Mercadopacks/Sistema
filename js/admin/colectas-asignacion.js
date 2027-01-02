// Módulo Colectas (pedido 2026-12-09/10, rediseño 2026-12-15): repartidores
// asignados a una colecta puntual (dirección+turno de clientes_colectas),
// con el precio que se le paga a CADA UNO (puede diferir entre
// repartidores de la misma colecta — confirmado con el usuario). Se abre
// directo desde la grilla de Colectas · Planificación (botón "Repartidores
// asignados" de cada fila) — NUNCA anidado arriba de otro modal (regla de
// diseño: nunca modal sobre modal). Antes vivía adentro del modal
// "Dirección y colecta" de Clientes; ese flujo se sacó por completo — ver
// js/pantallas/colectas-planificacion.js, que ahora concentra toda la
// gestión de colectas (alta/edición de dirección, chofer y horario) en una
// sola grilla.
//
// El modo de pago (día completo / por punto) NO se edita acá: es una
// configuración del repartidor/turno (choferes_roster_turno.modo_pago_
// colecta, se edita en Configuración > Repartidores) — acá solo se
// muestra de referencia, matcheando por el campo `turno` de la colecta.
import { filaEstado } from "../ui/estados.js";
import { sb } from "../core/supabase.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";

let colectaAbriendoId = null;
let asignacionData = [];
let choferesActivos = [];
let asignacionEditandoId = null;
let alCerrarAsignacion = null; // callback opcional del que abrió el modal (ver abrirAsignacionColecta)

const MODO_PAGO_LABEL = { dia: "Por día", punto: "Por punto" };

// Reusado por js/pantallas/colectas-planificacion.js (misma lista de
// choferes activos, sin volver a pedirla a Supabase).
export async function cargarChoferesActivos(){
  if(choferesActivos.length) return;
  const { data, error } = await sb.from("choferes_roster").select("id,nombre,activo").eq("activo", true).order("nombre");
  if(error){ console.error("Error cargando choferes_roster:", error); return; }
  choferesActivos = data || [];
}
export function obtenerChoferesActivos(){
  return choferesActivos;
}

function modoPagoDeChofer(choferId, turnoColecta){
  const fila = asignacionData.find(f => f.chofer_id === choferId);
  const turno = fila && fila.choferes_roster_turno ? fila.choferes_roster_turno.find(t => t.turno === turnoColecta) : null;
  return turno && turno.modo_pago_colecta ? MODO_PAGO_LABEL[turno.modo_pago_colecta] : "—";
}

export async function abrirAsignacionColecta(clientesColectasId, tituloColecta, alCerrar){
  colectaAbriendoId = clientesColectasId;
  alCerrarAsignacion = alCerrar || null;
  document.getElementById("modal-colectas-asignacion-titulo").textContent = `Repartidores asignados — ${tituloColecta}`;
  document.getElementById("form-asignacion-colecta").hidden = true;
  await cargarChoferesActivos();

  const [{ data, error }, { data: colecta, error: errColecta }] = await Promise.all([
    sb.from("colectas_asignacion")
      .select("id,chofer_id,precio,activo,choferes_roster(nombre)")
      .eq("clientes_colectas_id", clientesColectasId).eq("activo", true).order("id"),
    sb.from("clientes_colectas").select("turno").eq("id", clientesColectasId).single(),
  ]);
  if(error){ console.error("Error cargando colectas_asignacion:", error); return; }
  if(errColecta) console.error("Error cargando clientes_colectas:", errColecta);

  const turnoColecta = colecta ? colecta.turno : null;
  let modosPagoPorChofer = {};
  if(data && data.length){
    const { data: turnos, error: errTurnos } = await sb.from("choferes_roster_turno")
      .select("chofer_id,turno,modo_pago_colecta").in("chofer_id", data.map(f => f.chofer_id));
    if(errTurnos) console.error("Error cargando choferes_roster_turno:", errTurnos);
    (turnos || []).forEach(t => {
      if(t.turno === turnoColecta && t.modo_pago_colecta) modosPagoPorChofer[t.chofer_id] = MODO_PAGO_LABEL[t.modo_pago_colecta];
    });
  }

  asignacionData = (data || []).map(f => ({ ...f, _modoPago: modosPagoPorChofer[f.chofer_id] || "—" }));
  renderAsignacionColecta();
  document.getElementById("modal-colectas-asignacion").hidden = false;
}

function renderAsignacionColecta(){
  const tbody = document.getElementById("tabla-asignacion-colecta");
  if(!asignacionData.length){
    tbody.innerHTML = filaEstado(4, `Sin repartidores asignados.`);
    return;
  }
  tbody.innerHTML = asignacionData.map(f => `
    <tr data-id="${f.id}">
      <td>${f.choferes_roster ? f.choferes_roster.nombre : f.chofer_id}</td>
      <td>${f._modoPago}</td>
      <td>$ ${Number(f.precio).toLocaleString("es-AR", { minimumFractionDigits: 2 })}</td>
      <td class="col-opciones">
        <span class="opciones-fila">
          <button type="button" class="btn-icono-chico editar" data-id="${f.id}" title="Editar"><i data-lucide="pencil"></i></button>
          <button type="button" class="btn-icono-chico borrar" data-id="${f.id}" title="Quitar"><i data-lucide="trash-2"></i></button>
        </span>
      </td>
    </tr>
  `).join("");
  lucide.createIcons();
}

function abrirFormAsignacion(fila){
  asignacionEditandoId = fila ? fila.id : null;
  const sel = document.getElementById("asignacion-colecta-chofer");
  const yaAsignados = new Set(asignacionData.filter(f => !fila || f.id !== fila.id).map(f => f.chofer_id));
  sel.innerHTML = `<option value="">— Elegir —</option>` + choferesActivos
    .filter(c => !yaAsignados.has(c.id))
    .map(c => `<option value="${c.id}" ${fila && fila.chofer_id === c.id ? "selected" : ""}>${c.nombre}</option>`).join("");
  document.getElementById("asignacion-colecta-precio").value = fila ? fila.precio : "";
  document.getElementById("form-asignacion-colecta").hidden = false;
}

async function borrarAsignacion(id){
  if(!(await mostrarConfirmacion("¿Quitar este repartidor de la colecta? No se puede deshacer."))) return;
  const { error } = await sb.from("colectas_asignacion").update({ activo: false }).eq("id", id);
  if(error){ console.error(error); await mostrarAviso("No se pudo quitar."); return; }
  asignacionData = asignacionData.filter(f => f.id !== id);
  renderAsignacionColecta();
}

document.getElementById("btn-agregar-asignacion-colecta").addEventListener("click", ()=> abrirFormAsignacion(null));
document.getElementById("btn-cancelar-asignacion-colecta").addEventListener("click", ()=>{
  document.getElementById("form-asignacion-colecta").hidden = true;
});
document.getElementById("tabla-asignacion-colecta").addEventListener("click", (e)=>{
  const btnEditar = e.target.closest(".btn-icono-chico.editar");
  const btnBorrar = e.target.closest(".btn-icono-chico.borrar");
  if(btnEditar){
    const fila = asignacionData.find(f => f.id === Number(btnEditar.dataset.id));
    if(fila) abrirFormAsignacion(fila);
  }
  if(btnBorrar) borrarAsignacion(Number(btnBorrar.dataset.id));
});
document.getElementById("btn-guardar-asignacion-colecta").addEventListener("click", async ()=>{
  const choferId = Number(document.getElementById("asignacion-colecta-chofer").value) || null;
  const precio = parseFloat(document.getElementById("asignacion-colecta-precio").value);
  if(!choferId){ await mostrarAviso("Elegí un repartidor."); return; }
  if(!(precio >= 0)){ await mostrarAviso("El precio es obligatorio."); return; }

  const btn = document.getElementById("btn-guardar-asignacion-colecta");
  btn.disabled = true;
  try {
    const resultado = asignacionEditandoId
      ? await sb.from("colectas_asignacion").update({ precio }).eq("id", asignacionEditandoId).select("id,chofer_id,precio,activo,choferes_roster(nombre)").single()
      : await sb.from("colectas_asignacion").insert({ clientes_colectas_id: colectaAbriendoId, chofer_id: choferId, precio }).select("id,chofer_id,precio,activo,choferes_roster(nombre)").single();
    if(resultado.error){ console.error("Error guardando colectas_asignacion:", resultado.error); await mostrarAviso("No se pudo guardar (¿ese repartidor ya estaba asignado a esta colecta?)."); return; }
    const fila = { ...resultado.data, _modoPago: (asignacionData.find(f => f.chofer_id === resultado.data.chofer_id) || {})._modoPago || "—" };
    if(asignacionEditandoId){
      const idx = asignacionData.findIndex(f => f.id === asignacionEditandoId);
      if(idx !== -1) asignacionData[idx] = fila;
    } else {
      asignacionData.push(fila);
    }
    renderAsignacionColecta();
    document.getElementById("form-asignacion-colecta").hidden = true;
  } finally {
    btn.disabled = false;
  }
});
function cerrarModalAsignacion(){
  document.getElementById("modal-colectas-asignacion").hidden = true;
  if(alCerrarAsignacion) alCerrarAsignacion();
  alCerrarAsignacion = null;
}
document.getElementById("modal-colectas-asignacion-cerrar").addEventListener("click", cerrarModalAsignacion);
document.getElementById("modal-colectas-asignacion").addEventListener("click", (e)=>{
  if(e.target.id === "modal-colectas-asignacion") cerrarModalAsignacion();
});
