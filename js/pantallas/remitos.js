// Remitos: subsección de Fallidos y Cambios para devolver a la tienda los
// envíos ya recibidos en planta (pedido 2026-12-05). Sub-vista propia en
// el sidebar (mismo patrón que Asistencia/Operación en vivo bajo
// Repartidores), no un modo/chip dentro de Fallidos y Cambios — el flujo
// acá es "armar y entregar un documento", no "resolver un caso puntual",
// así que tiene su propio estado, sin tocar stateFallidos.
// Usa el global "lucide" cargado por CDN en index.html.
import { sb } from "../core/supabase.js";
import { tituloTexto, tituloNombre, formatearFecha, formatearFechaHora } from "../core/formato.js";
import { mostrarAviso } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico } from "../ui/combos.js";
import { abrirModalAbm } from "../ui/modal-abm.js";
import { generarPdfRemito } from "../ui/remito-pdf.js";

const stateRemitos = {
  candidatos: [], // filas de fallidos_seguimiento (estatus=recibido_planta) + su envío embebido
  search: "", tienda: "",
  seleccionados: new Set(), // id (bigint) de fallidos_seguimiento
  historial: [],
};

// `fallidos_seguimiento.id_interno` referencia a `envios.id_interno` (FK
// saliente desde esta tabla) — PostgREST devuelve el embed como un objeto
// único por fila, no un array (ver mismo criterio documentado para
// envios_contacto_destinatario en fallidos.js).
const COLUMNAS_CANDIDATO_REMITO = "id,id_interno,fecha_cierre,motivo_cierre,duplicado,envios(tracking,cliente,localidad,cadete)";

export async function cargarRemitos(){
  stateRemitos.seleccionados.clear();
  const [{ data: candidatos, error: errC }, { data: historial, error: errH }] = await Promise.all([
    sb.from("fallidos_seguimiento").select(COLUMNAS_CANDIDATO_REMITO).eq("estatus", "recibido_planta"),
    sb.from("remitos").select("*").order("creado_en", { ascending: false }),
  ]);
  if(errC){ console.error("Error cargando candidatos a remito:", errC); }
  if(errH){ console.error("Error cargando historial de remitos:", errH); }
  stateRemitos.candidatos = (candidatos || []).filter(c => c.envios); // envío borrado/sin acceso: no se puede armar remito con eso
  stateRemitos.historial = historial || [];
  llenarFiltroTiendaRemitos();
  renderCandidatosRemitos();
  renderHistorialRemitos();
}

// Opciones del combo "Tienda" armadas desde los candidatos ya cargados
// (no una lista fija: "cliente" es texto libre de Lightdata, no un ABM) —
// mismo patrón que llenarFiltrosAdminChoferes() en js/admin/choferes.js,
// PERO con una diferencia real: choferes.js solo llama a esta función una
// vez en la vida de la pantalla (cargarAdminChoferes() se corta antes en
// cualquier recarga posterior), mientras que acá cargarRemitos() SÍ se
// vuelve a llamar en la misma sesión (justo después de generar un
// remito). Por eso el <li> no se reconstruye en cada carga — solo la
// primera vez (bug real detectado en pruebas: reconstruir el <ul> en cada
// recarga deja a los <li> nuevos sin los listeners de clic, que
// crearComboGenerico solo engancha una vez, al crearse). El efecto es el
// mismo trade-off aceptado en el plan: una tienda que aparece recién a
// mitad de sesión no se ve en el filtro hasta reentrar a la pantalla.
let remitosFiltroInicializado = false;
function llenarFiltroTiendaRemitos(){
  if(remitosFiltroInicializado) return;
  const tiendas = [...new Set(stateRemitos.candidatos.map(c => c.envios.cliente).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  document.querySelector("#combo-tienda-remitos .combo-filtro-lista").innerHTML =
    `<li data-valor="" aria-selected="true">Todas</li>` + tiendas.map(t => `<li data-valor="${t.replace(/"/g, "&quot;")}">${tituloTexto(t)}</li>`).join("");
  crearPopoverGenerico("popover-filtros-remitos");
  crearComboGenerico("combo-tienda-remitos", (valor)=>{ stateRemitos.tienda = valor; renderCandidatosRemitos(); });
  remitosFiltroInicializado = true;
}

function claveCandidatoRemito(c){ return String(c.id); }

function renderCandidatosRemitos(){
  let filas = stateRemitos.candidatos;
  if(stateRemitos.tienda) filas = filas.filter(c => c.envios.cliente === stateRemitos.tienda);
  const q = stateRemitos.search;
  if(q){
    filas = filas.filter(c =>
      (c.envios.tracking || "").toLowerCase().includes(q) ||
      (c.envios.cliente || "").toLowerCase().includes(q) ||
      (c.envios.localidad || "").toLowerCase().includes(q)
    );
  }
  filas = [...filas].sort((a, b) => (a.fecha_cierre || "").localeCompare(b.fecha_cierre || ""));

  const tbody = document.getElementById("tabla-remitos-candidatos");
  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="7" class="sin-datos">No hay envíos recibidos en planta pendientes de devolver.</td></tr>`;
    actualizarToolbarSeleccionRemitos([]);
    return;
  }
  tbody.innerHTML = filas.map(c => {
    const clave = claveCandidatoRemito(c);
    return `
    <tr>
      <td style="text-align:center;"><input type="checkbox" class="check-fila-remito" data-clave="${clave}" ${stateRemitos.seleccionados.has(clave) ? "checked" : ""} /></td>
      <td>${c.envios.tracking || "—"}</td>
      <td>${tituloTexto(c.envios.cliente) || "—"}</td>
      <td>${tituloTexto(c.envios.localidad) || "—"}</td>
      <td>${tituloNombre(c.envios.cadete) || "—"}${c.duplicado ? ' <span class="badge gris">Duplicado</span>' : ""}</td>
      <td>${c.fecha_cierre ? formatearFecha(c.fecha_cierre) : "—"}</td>
      <td class="texto-muted">${c.motivo_cierre || "—"}</td>
    </tr>`;
  }).join("");
  actualizarToolbarSeleccionRemitos(filas.map(claveCandidatoRemito));
}

// Mismo mecanismo de selección masiva que Fallidos y Cambios
// (actualizarToolbarSeleccionFallidos/wireSeleccionFilaFallidos en
// fallidos.js) — un Set de claves + checkbox "seleccionar todos" que
// solo ve las filas renderizadas en este momento.
function actualizarToolbarSeleccionRemitos(claves){
  const seleccionadosEnVista = claves.filter(c => stateRemitos.seleccionados.has(c));
  const checkTodos = document.getElementById("check-todos-remitos");
  const btn = document.getElementById("btn-generar-remito");
  const count = document.getElementById("remitos-seleccionados-count");
  checkTodos.checked = claves.length > 0 && seleccionadosEnVista.length === claves.length;
  checkTodos.indeterminate = seleccionadosEnVista.length > 0 && seleccionadosEnVista.length < claves.length;
  checkTodos.onchange = () => {
    if(checkTodos.checked) claves.forEach(c => stateRemitos.seleccionados.add(c));
    else claves.forEach(c => stateRemitos.seleccionados.delete(c));
    renderCandidatosRemitos();
  };
  btn.hidden = seleccionadosEnVista.length === 0;
  count.textContent = seleccionadosEnVista.length;
}

document.getElementById("tabla-remitos-candidatos").addEventListener("change", (e)=>{
  const check = e.target.closest(".check-fila-remito");
  if(!check) return;
  const clave = check.dataset.clave;
  if(check.checked) stateRemitos.seleccionados.add(clave);
  else stateRemitos.seleccionados.delete(clave);
  const claves = [...document.getElementById("tabla-remitos-candidatos").querySelectorAll(".check-fila-remito")].map(c => c.dataset.clave);
  actualizarToolbarSeleccionRemitos(claves);
});

document.getElementById("buscar-remitos").addEventListener("input", (e)=>{
  stateRemitos.search = e.target.value.trim().toLowerCase();
  renderCandidatosRemitos();
});

async function abrirConfirmacionRemito(){
  const claves = [...document.getElementById("tabla-remitos-candidatos").querySelectorAll(".check-fila-remito:checked")].map(c => c.dataset.clave);
  const elegidos = stateRemitos.candidatos.filter(c => claves.includes(claveCandidatoRemito(c)));
  if(!elegidos.length) return;

  // Un remito es siempre de una sola tienda (pedido 2026-12-05) — la
  // grilla ya se filtra por tienda antes de elegir, pero esto evita que
  // una selección hecha con el filtro en "Todas" mezcle dos tiendas sin
  // que nadie se dé cuenta.
  const tiendas = new Set(elegidos.map(c => c.envios.cliente));
  if(tiendas.size > 1){
    await mostrarAviso("Los envíos elegidos son de más de una tienda — filtrá por Tienda (botón Filtrar) y elegí solo los de una, para que cada remito sea de un solo destino.");
    return;
  }
  const cliente = elegidos[0].envios.cliente;

  abrirModalAbm(`Confirmar remito — ${tituloTexto(cliente)} (${elegidos.length} envío${elegidos.length === 1 ? "" : "s"})`, [
    { clave: "observaciones", label: "Observaciones (opcional)", tipo: "texto" },
  ], {}, async (vals)=>{
    const { data: remito, error: errRemito } = await sb.from("remitos")
      .insert({ cliente, cantidad_envios: elegidos.length, observaciones: vals.observaciones || null })
      .select().single();
    if(errRemito){ console.error("Error creando remito:", errRemito); await mostrarAviso("No se pudo generar el remito."); return false; }

    const { error: errDetalle } = await sb.from("remito_detalle")
      .insert(elegidos.map(c => ({ remito_id: remito.id, id_interno: c.id_interno })));
    if(errDetalle){ console.error("Error guardando detalle del remito:", errDetalle); await mostrarAviso("El remito se creó pero no se pudo guardar el detalle. Revisalo en el historial."); return; }

    const { error: errEstatus } = await sb.from("fallidos_seguimiento")
      .update({ estatus: "devuelto_tienda" })
      .in("id", elegidos.map(c => c.id));
    if(errEstatus) console.error("Error marcando devuelto a tienda:", errEstatus);

    await generarPdfRemito({
      remito,
      filas: elegidos.map(c => ({ tracking: c.envios.tracking, localidad: c.envios.localidad, motivo_cierre: c.motivo_cierre })),
    });

    stateRemitos.seleccionados.clear();
    cargarRemitos();
  });

  // abrirModalAbm no tiene un tipo de campo "solo texto" para listar los
  // envíos elegidos — se inserta a mano arriba de "Observaciones", mismo
  // truco que abrirModalCorregirEnvio() en liquidacion-clientes.js.
  const cont = document.getElementById("modal-abm-campos");
  cont.insertAdjacentHTML("afterbegin", `
    <div class="campo-span-completo texto-muted" style="margin-bottom:14px; max-height:180px; overflow-y:auto; font-size:13px; line-height:1.6;">
      ${elegidos.map(c => `${c.envios.tracking || "—"} · ${tituloTexto(c.envios.localidad) || "—"}`).join("<br>")}
    </div>
  `);
}
document.getElementById("btn-generar-remito").addEventListener("click", abrirConfirmacionRemito);

function renderHistorialRemitos(){
  const tbody = document.getElementById("tabla-remitos-historial");
  if(!stateRemitos.historial.length){
    tbody.innerHTML = `<tr><td colspan="4" class="sin-datos">Todavía no se generó ningún remito.</td></tr>`;
    return;
  }
  tbody.innerHTML = stateRemitos.historial.map(r => `
    <tr>
      <td>${formatearFechaHora(r.creado_en)}</td>
      <td>${tituloTexto(r.cliente) || "—"}</td>
      <td>${r.cantidad_envios}</td>
      <td class="col-opciones">
        <button type="button" class="btn-icono-chico ver-remito" data-id="${r.id}" title="Ver detalle"><i data-lucide="eye"></i></button>
        <button type="button" class="btn-icono-chico reimprimir-remito" data-id="${r.id}" title="Reimprimir PDF"><i data-lucide="printer"></i></button>
      </td>
    </tr>`).join("");
  lucide.createIcons();
}

async function obtenerDetalleRemito(remitoId){
  const remito = stateRemitos.historial.find(r => r.id === remitoId);
  if(!remito) return null;
  const { data, error } = await sb.from("remito_detalle")
    .select("id_interno,envios(tracking,cliente,localidad)")
    .eq("remito_id", remitoId);
  if(error){ console.error("Error cargando detalle del remito:", error); await mostrarAviso("No se pudo cargar el detalle de ese remito."); return null; }
  return { remito, filas: (data || []).map(d => ({ tracking: d.envios ? d.envios.tracking : null, localidad: d.envios ? d.envios.localidad : null })) };
}

document.getElementById("tabla-remitos-historial").addEventListener("click", async (e)=>{
  const btnVer = e.target.closest(".ver-remito");
  const btnReimprimir = e.target.closest(".reimprimir-remito");
  if(!btnVer && !btnReimprimir) return;
  const remitoId = Number((btnVer || btnReimprimir).dataset.id);
  const detalle = await obtenerDetalleRemito(remitoId);
  if(!detalle) return;
  if(btnReimprimir){
    await generarPdfRemito({ remito: detalle.remito, filas: detalle.filas.map(f => ({ ...f, motivo_cierre: null })) });
    return;
  }
  // abrirModalAbm no tiene un modo "solo lectura" (el botón "Guardar"
  // siempre está) — en vez de ocultarlo a mano (modal-abm es un singleton
  // compartido por TODA la app; si algo interrumpe el flujo antes de
  // restaurarlo, el botón quedaría oculto para cualquier otro modal del
  // sistema), se lo deja como un "Cerrar" de hecho: el onGuardar de este
  // modal no escribe nada.
  abrirModalAbm(`Remito ${remitoId} — ${tituloTexto(detalle.remito.cliente)}`, [], {}, async ()=>{});
  const cont = document.getElementById("modal-abm-campos");
  cont.insertAdjacentHTML("afterbegin", `
    <div class="campo-span-completo texto-muted" style="font-size:13px; line-height:1.6;">
      <div style="margin-bottom:8px;">${formatearFechaHora(detalle.remito.creado_en)} · ${detalle.filas.length} envío${detalle.filas.length === 1 ? "" : "s"}${detalle.remito.observaciones ? ` · ${detalle.remito.observaciones}` : ""}</div>
      ${detalle.filas.map(f => `${f.tracking || "—"} · ${tituloTexto(f.localidad) || "—"}`).join("<br>")}
    </div>
  `);
});
