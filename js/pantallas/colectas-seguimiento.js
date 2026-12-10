// Módulo Colectas (pedido 2026-12-09/10): submenú "Seguimiento" —
// operación del día (equivalente a "Registro_Colectas" de la planilla
// vieja). Pantalla operativa "en vivo" (excepción explícita a la regla
// de "nunca inline editable", mismo criterio que Asistencia).
import { sb } from "../core/supabase.js";
import { tituloTexto } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { fechaART } from "../core/fechas.js";

let fechaActual = null;
let filas = []; // colectas_diarias del día, con chofer/dirección ya resueltos
let choferParaExtra = null;
let colectasActivasParaExtra = []; // clientes_colectas + colectas_asignacion activas, para el combo de "extra"

const DIAS_SEMANA_JS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const ABREVIATURAS = {
  lunes: "lunes", lun: "lunes", l: "lunes",
  martes: "martes", mar: "martes",
  miercoles: "miercoles", "miércoles": "miercoles", mier: "miercoles", mie: "miercoles", x: "miercoles",
  jueves: "jueves", jue: "jueves", j: "jueves",
  viernes: "viernes", vie: "viernes", v: "viernes",
  sabado: "sabado", "sábado": "sabado", sab: "sabado", s: "sabado",
  domingo: "domingo", dom: "domingo", d: "domingo",
};
const ORDEN_DIAS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"];

function sinAcentos(s){
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Parser de "DIAS COLECTA" (texto libre) -- ver sección 4.3 de
// `Modulo_Colectas_Especificacion (1).md`: rangos, listas, abreviaturas,
// "L-V"/"L-S", "Todos los días", sin acentos/mayúsculas indistinto.
function diaCorresponde(diasTexto, fechaDate){
  if(!diasTexto) return false;
  const texto = sinAcentos(diasTexto.toLowerCase().trim());
  const diaSemanaIdx = fechaDate.getDay(); // 0=domingo
  const diaHoy = ORDEN_DIAS[(diaSemanaIdx + 6) % 7]; // reordenado a lunes..domingo

  if(texto.includes("todos los dias")) return true;
  if(texto === "l-v") return ["lunes","martes","miercoles","jueves","viernes"].includes(diaHoy);
  if(texto === "l-s") return ["lunes","martes","miercoles","jueves","viernes","sabado"].includes(diaHoy);

  // Rango "X a Y" (ej. "lunes a sabado", "martes a jueves")
  const rango = texto.match(/^([a-z]+)\s+a\s+([a-z]+)$/);
  if(rango){
    const desde = ABREVIATURAS[rango[1]], hasta = ABREVIATURAS[rango[2]];
    if(desde && hasta){
      const iDesde = ORDEN_DIAS.indexOf(desde), iHasta = ORDEN_DIAS.indexOf(hasta), iHoy = ORDEN_DIAS.indexOf(diaHoy);
      if(iDesde <= iHasta) return iHoy >= iDesde && iHoy <= iHasta;
      return iHoy >= iDesde || iHoy <= iHasta; // rango que da la vuelta (ej. viernes a lunes)
    }
  }

  // Lista ("lunes, miercoles y viernes", "martes y jueves")
  const partes = texto.split(/,|\by\b/).map(p => p.trim()).filter(Boolean);
  return partes.some(p => ABREVIATURAS[p] === diaHoy);
}

export async function cargarColectasSeguimiento(){
  const input = document.getElementById("fecha-colectas-seguimiento");
  if(!input.value) input.value = fechaART(0);
  fechaActual = input.value;
  await cargarDelDia();
}

async function cargarDelDia(){
  const { data, error } = await sb.from("colectas_diarias")
    .select("id,chofer_id,direccion,turno,hora_colecta,llego,hora_llegada,monto,extra,observacion,choferes_roster(nombre)")
    .eq("fecha", fechaActual)
    .order("hora_colecta");
  if(error){ console.error("Error cargando colectas_diarias:", error); return; }
  filas = data || [];
  render();
}

function render(){
  const total = filas.length;
  const llegaron = filas.filter(f => f.llego).length;
  document.getElementById("resumen-colectas-seguimiento").textContent =
    total ? `${llegaron}/${total} colectas llegadas` : "Sin colectas generadas para este día.";

  const porChofer = {};
  filas.forEach(f => {
    const nombre = f.choferes_roster ? f.choferes_roster.nombre : `Repartidor ${f.chofer_id}`;
    (porChofer[f.chofer_id] = porChofer[f.chofer_id] || { nombre, filas: [] }).filas.push(f);
  });

  const cont = document.getElementById("grupos-colectas-seguimiento");
  const grupos = Object.entries(porChofer).sort((a, b) => a[1].nombre.localeCompare(b[1].nombre));
  if(!grupos.length){
    cont.innerHTML = `<div class="card sin-datos">Sin colectas generadas para este día — tocá "Generar colectas de hoy".</div>`;
    return;
  }
  cont.innerHTML = grupos.map(([choferId, g]) => {
    const llegaronChofer = g.filas.filter(f => f.llego).length;
    return `
    <div class="card">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
        <h3 style="margin:0;">${tituloTexto(g.nombre)} <span class="texto-muted" style="font-weight:normal;">(${llegaronChofer}/${g.filas.length})</span></h3>
        <button type="button" class="btn-filtrar btn-agregar-extra-chofer" data-chofer-id="${choferId}"><i data-lucide="plus"></i>Agregar colecta extra</button>
      </div>
      <div class="tabla-scroll">
        <table>
          <thead><tr><th>Hora</th><th>Dirección</th><th>Monto</th><th>Llegó</th><th>Hora llegada</th><th>Observación</th></tr></thead>
          <tbody>
            ${g.filas.map(f => `
              <tr data-id="${f.id}">
                <td>${f.hora_colecta ? f.hora_colecta.slice(0, 5) : "—"}</td>
                <td>${tituloTexto(f.direccion)}${f.extra ? ' <span class="badge gris">Extra</span>' : ""}</td>
                <td>$ ${Number(f.monto).toLocaleString("es-AR", { minimumFractionDigits: 2 })}</td>
                <td><input type="checkbox" class="chk-llego" data-id="${f.id}" ${f.llego ? "checked" : ""} /></td>
                <td>${f.hora_llegada ? new Date(f.hora_llegada).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" }) : "—"}</td>
                <td><input type="text" class="cel-input txt-observacion" data-id="${f.id}" value="${(f.observacion || "").replace(/"/g, "&quot;")}" /></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>`;
  }).join("");
  lucide.createIcons();
}

async function generarColectasDelDia(){
  const fecha = fechaActual;
  const fechaDate = new Date(fecha + "T00:00:00");

  const { data: asignaciones, error } = await sb.from("colectas_asignacion")
    .select("id,precio,chofer_id,clientes_colectas_id,clientes_colectas(did_cliente,direccion,turno,dias,hora,activo)")
    .eq("activo", true);
  if(error){ console.error("Error cargando colectas_asignacion:", error); await mostrarAviso("No se pudo generar."); return; }

  const { data: turnosChofer, error: errTurnos } = await sb.from("choferes_roster_turno").select("chofer_id,turno,modo_pago_colecta");
  if(errTurnos) console.error("Error cargando choferes_roster_turno:", errTurnos);
  const modoPagoPorChoferTurno = {};
  (turnosChofer || []).forEach(t => { modoPagoPorChoferTurno[`${t.chofer_id}|${t.turno}`] = t.modo_pago_colecta; });

  const candidatas = (asignaciones || []).filter(a => a.clientes_colectas && a.clientes_colectas.activo && diaCorresponde(a.clientes_colectas.dias, fechaDate));

  // Modo "por día": se le paga una sola vez por día, sin importar cuántas
  // colectas tenga ese turno -- se le asigna el monto a la primera
  // (ordenada por hora) y 0 a las demás del mismo chofer+modo "dia" ese
  // día; "por punto" cobra el precio en cada colecta.
  candidatas.sort((a, b) => (a.clientes_colectas.hora || "").localeCompare(b.clientes_colectas.hora || ""));
  const yaPagoDiaPorChofer = new Set();
  const payload = candidatas.map(a => {
    const modo = modoPagoPorChoferTurno[`${a.chofer_id}|${a.clientes_colectas.turno}`] || "punto";
    let monto = a.precio;
    if(modo === "dia"){
      if(yaPagoDiaPorChofer.has(a.chofer_id)) monto = 0;
      else yaPagoDiaPorChofer.add(a.chofer_id);
    }
    return {
      fecha, colectas_asignacion_id: a.id, chofer_id: a.chofer_id, did_cliente: a.clientes_colectas.did_cliente,
      direccion: a.clientes_colectas.direccion, turno: a.clientes_colectas.turno, hora_colecta: a.clientes_colectas.hora,
      monto, extra: false,
    };
  });

  if(!payload.length){ await mostrarAviso("No hay colectas planificadas para este día."); return; }

  const { error: errInsert } = await sb.from("colectas_diarias").upsert(payload, { onConflict: "fecha,colectas_asignacion_id", ignoreDuplicates: true });
  if(errInsert){ console.error("Error generando colectas_diarias:", errInsert); await mostrarAviso("No se pudo generar."); return; }
  await cargarDelDia();
}

document.getElementById("fecha-colectas-seguimiento").addEventListener("change", (e)=>{
  fechaActual = e.target.value;
  cargarDelDia();
});
document.getElementById("btn-generar-colectas-dia").addEventListener("click", generarColectasDelDia);

document.getElementById("grupos-colectas-seguimiento").addEventListener("change", async (e)=>{
  if(e.target.classList.contains("chk-llego")){
    const id = Number(e.target.dataset.id);
    const llego = e.target.checked;
    const { error } = await sb.from("colectas_diarias").update({ llego, hora_llegada: llego ? new Date().toISOString() : null }).eq("id", id);
    if(error){ console.error(error); await mostrarAviso("No se pudo guardar."); e.target.checked = !llego; return; }
    await cargarDelDia();
  }
});
document.getElementById("grupos-colectas-seguimiento").addEventListener("change", async (e)=>{
  if(e.target.classList.contains("txt-observacion")){
    const id = Number(e.target.dataset.id);
    const { error } = await sb.from("colectas_diarias").update({ observacion: e.target.value.trim() || null }).eq("id", id);
    if(error){ console.error(error); await mostrarAviso("No se pudo guardar la observación."); }
  }
});
document.getElementById("grupos-colectas-seguimiento").addEventListener("click", async (e)=>{
  const btn = e.target.closest(".btn-agregar-extra-chofer");
  if(!btn) return;
  choferParaExtra = Number(btn.dataset.choferId);
  if(!colectasActivasParaExtra.length){
    const { data, error } = await sb.from("clientes_colectas").select("id,direccion,localidad").eq("activo", true).order("direccion");
    if(error){ console.error(error); await mostrarAviso("No se pudo cargar el listado de tiendas."); return; }
    colectasActivasParaExtra = data || [];
  }
  const sel = document.getElementById("colecta-extra-origen");
  sel.innerHTML = `<option value="">— Elegir —</option>` + colectasActivasParaExtra
    .map(c => `<option value="${c.id}">${tituloTexto(c.direccion)}${c.localidad ? " — " + tituloTexto(c.localidad) : ""}</option>`).join("");
  document.getElementById("colecta-extra-precio").value = "";
  document.getElementById("modal-colecta-extra").hidden = false;
});
document.getElementById("btn-cancelar-colecta-extra").addEventListener("click", ()=>{
  document.getElementById("modal-colecta-extra").hidden = true;
});
document.getElementById("modal-colecta-extra").addEventListener("click", (e)=>{
  if(e.target.id === "modal-colecta-extra") document.getElementById("modal-colecta-extra").hidden = true;
});
document.getElementById("btn-guardar-colecta-extra").addEventListener("click", async ()=>{
  const colectaId = Number(document.getElementById("colecta-extra-origen").value) || null;
  const precio = parseFloat(document.getElementById("colecta-extra-precio").value);
  if(!colectaId){ await mostrarAviso("Elegí una tienda/dirección."); return; }
  if(!(precio >= 0)){ await mostrarAviso("El precio es obligatorio."); return; }
  const colecta = colectasActivasParaExtra.find(c => c.id === colectaId);

  const btn = document.getElementById("btn-guardar-colecta-extra");
  btn.disabled = true;
  try {
    const { data: ccFull, error: errCc } = await sb.from("clientes_colectas").select("did_cliente,turno").eq("id", colectaId).single();
    if(errCc){ console.error(errCc); await mostrarAviso("No se pudo agregar."); return; }
    const { error } = await sb.from("colectas_diarias").insert({
      fecha: fechaActual, colectas_asignacion_id: null, chofer_id: choferParaExtra, did_cliente: ccFull.did_cliente,
      direccion: colecta.direccion, turno: ccFull.turno, hora_colecta: null, monto: precio, extra: true,
    });
    if(error){ console.error(error); await mostrarAviso("No se pudo agregar."); return; }
    document.getElementById("modal-colecta-extra").hidden = true;
    await cargarDelDia();
  } finally {
    btn.disabled = false;
  }
});
