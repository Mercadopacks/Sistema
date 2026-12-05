// Remitos: subsección de Fallidos y Cambios para devolver a la tienda los
// envíos ya recibidos en planta (pedido 2026-12-05). Sub-vista propia en
// el sidebar (mismo patrón que Asistencia/Operación en vivo bajo
// Repartidores), no un modo/chip dentro de Fallidos y Cambios — el flujo
// acá es "armar y entregar un documento", no "resolver un caso puntual",
// así que tiene su propio estado, sin tocar stateFallidos.
// Pedido 2026-12-05 (2da vuelta): el historial pasa a ser la vista
// principal (antes eran 2 tarjetas fijas); "Generar remito" ahora abre un
// modal propio con la selección de envíos, y un remito ya generado se
// puede anular (revierte fallidos_seguimiento a 'recibido_planta').
// Usa el global "lucide" cargado por CDN en index.html.
import { sb } from "../core/supabase.js";
import { tituloTexto, formatearFechaHora } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico, resetearCombo } from "../ui/combos.js";
import { abrirModalAbm } from "../ui/modal-abm.js";
import { direccionDe } from "./fallidos.js";
import { stateSesion } from "../core/sesion.js";
import { generarPdfRemito } from "../ui/remito-pdf.js";

const stateRemitos = {
  candidatos: [], // filas de fallidos_seguimiento (estatus=recibido_planta) + su envío embebido
  search: "", tienda: "",
  seleccionados: new Set(), // id (bigint) de fallidos_seguimiento
  historial: [],
  historialSearch: "", historialTienda: "", historialEstado: "",
};

// `fallidos_seguimiento.id_interno` referencia a `envios.id_interno` (FK
// saliente desde esta tabla) — PostgREST devuelve el embed como un objeto
// único por fila, no un array (ver mismo criterio documentado para
// envios_contacto_destinatario en fallidos.js).
const COLUMNAS_CANDIDATO_REMITO = "id,id_interno,fecha_cierre,motivo_cierre,duplicado,envios(tracking,cliente,origen,estado,fecha_mercadopacks,envios_contacto_destinatario(direccion))";
// Mismos campos que arriba, usados para "Ver detalle"/"Reimprimir" del
// historial — se resuelven en vivo (join a envios), no desde un snapshot
// guardado, porque "Último estado" es por definición algo que cambia.
const COLUMNAS_DETALLE_REMITO = "id_interno,fallidos_seguimiento_id,envios(tracking,cliente,origen,estado,fecha_mercadopacks,envios_contacto_destinatario(direccion))";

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
  llenarFiltroTiendaHistorialRemitos();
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
// Pedido 2026-12-05 (3ra vuelta): elegir tienda es un paso obligatorio
// antes de ver el listado (no un filtro opcional sobre "Todas") — el <li>
// por defecto pasa a ser un placeholder sin envíos propios.
let remitosFiltroInicializado = false;
function llenarFiltroTiendaRemitos(){
  if(remitosFiltroInicializado) return;
  const tiendas = [...new Set(stateRemitos.candidatos.map(c => c.envios.cliente).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  document.querySelector("#combo-tienda-remitos .combo-filtro-lista").innerHTML =
    `<li data-valor="" aria-selected="true">Elegí una tienda…</li>` + tiendas.map(t => `<li data-valor="${t.replace(/"/g, "&quot;")}">${tituloTexto(t)}</li>`).join("");
  crearComboGenerico("combo-tienda-remitos", (valor)=>{ stateRemitos.tienda = valor; actualizarVisibilidadCandidatosRemitos(); renderCandidatosRemitos(); });
  remitosFiltroInicializado = true;
}

// Muestra el listado recién cuando se eligió una tienda — antes de eso
// solo se ve el mensaje de "elegí una tienda" (pedido 2026-12-05, 3ra
// vuelta: evita mostrar de entrada TODOS los envíos pendientes de TODAS
// las tiendas mezclados, que además hacía al modal más alto de lo
// necesario).
function actualizarVisibilidadCandidatosRemitos(){
  const hayTienda = !!stateRemitos.tienda;
  document.getElementById("remitos-sin-tienda").hidden = hayTienda;
  document.getElementById("remitos-candidatos-wrap").hidden = !hayTienda;
  document.getElementById("buscar-remitos").disabled = !hayTienda;
}

// Mismo trade-off que arriba (una sola vez por entrada a la pantalla),
// pero con las tiendas del HISTORIAL (no de los candidatos pendientes).
let remitosFiltroHistorialInicializado = false;
function llenarFiltroTiendaHistorialRemitos(){
  if(remitosFiltroHistorialInicializado) return;
  const tiendas = [...new Set(stateRemitos.historial.map(r => r.cliente).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  document.querySelector("#combo-tienda-remitos-historial .combo-filtro-lista").innerHTML =
    `<li data-valor="" aria-selected="true">Todas</li>` + tiendas.map(t => `<li data-valor="${t.replace(/"/g, "&quot;")}">${tituloTexto(t)}</li>`).join("");
  crearPopoverGenerico("popover-filtros-remitos-historial");
  crearComboGenerico("combo-tienda-remitos-historial", (valor)=>{ stateRemitos.historialTienda = valor; renderHistorialRemitos(); });
  crearComboGenerico("combo-estado-remitos-historial", (valor)=>{ stateRemitos.historialEstado = valor; renderHistorialRemitos(); });
  remitosFiltroHistorialInicializado = true;
}

function claveCandidatoRemito(c){ return String(c.id); }

function renderCandidatosRemitos(){
  if(!stateRemitos.tienda){ actualizarToolbarSeleccionRemitos([]); return; }
  let filas = stateRemitos.candidatos.filter(c => c.envios.cliente === stateRemitos.tienda);
  const q = stateRemitos.search;
  if(q){
    filas = filas.filter(c =>
      (c.envios.tracking || "").toLowerCase().includes(q) ||
      (c.envios.cliente || "").toLowerCase().includes(q) ||
      direccionDe(c.envios).toLowerCase().includes(q)
    );
  }
  filas = [...filas].sort((a, b) => (a.envios.fecha_mercadopacks || "").localeCompare(b.envios.fecha_mercadopacks || ""));

  const tbody = document.getElementById("tabla-remitos-candidatos");
  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="6" class="sin-datos">No hay envíos recibidos en planta pendientes de devolver.</td></tr>`;
    actualizarToolbarSeleccionRemitos([]);
    return;
  }
  tbody.innerHTML = filas.map(c => {
    const clave = claveCandidatoRemito(c);
    return `
    <tr>
      <td style="text-align:center;"><input type="checkbox" class="check-fila-remito" data-clave="${clave}" ${stateRemitos.seleccionados.has(clave) ? "checked" : ""} /></td>
      <td>${tituloTexto(c.envios.origen) || "—"}</td>
      <td>${c.envios.tracking || "—"}${c.duplicado ? ' <span class="badge gris">Duplicado</span>' : ""}</td>
      <td>${formatearFechaHora(c.envios.fecha_mercadopacks)}</td>
      <td>${direccionDe(c.envios)}</td>
      <td>${tituloTexto(c.envios.estado) || "—"}</td>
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
  btn.disabled = seleccionadosEnVista.length === 0;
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

// ----- Modal "Generar remito" (candidatos a devolver) -----
// Pedido 2026-12-05 (3ra vuelta): arranca siempre sin tienda elegida (se
// resetea el combo y la búsqueda), mismo criterio que "entro, filtro, me
// voy y vuelvo" del resto de la app (resetearCombo) — no arrastra la
// tienda de la última vez que se generó un remito.
document.getElementById("btn-abrir-generar-remito").addEventListener("click", ()=>{
  document.getElementById("modal-generar-remito").hidden = false;
  stateRemitos.tienda = ""; stateRemitos.search = "";
  document.getElementById("buscar-remitos").value = "";
  resetearCombo("combo-tienda-remitos");
  actualizarVisibilidadCandidatosRemitos();
  renderCandidatosRemitos();
});
document.getElementById("modal-generar-remito-cerrar").addEventListener("click", ()=>{
  document.getElementById("modal-generar-remito").hidden = true;
  stateRemitos.seleccionados.clear();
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
      .insert(elegidos.map(c => ({ remito_id: remito.id, id_interno: c.id_interno, fallidos_seguimiento_id: c.id })));
    if(errDetalle){ console.error("Error guardando detalle del remito:", errDetalle); await mostrarAviso("El remito se creó pero no se pudo guardar el detalle. Revisalo en el historial."); return; }

    const { error: errEstatus } = await sb.from("fallidos_seguimiento")
      .update({ estatus: "devuelto_tienda" })
      .in("id", elegidos.map(c => c.id));
    if(errEstatus) console.error("Error marcando devuelto a tienda:", errEstatus);

    await generarPdfRemito({ remito, filas: elegidos.map(filaPdfDesdeCandidato) });

    stateRemitos.seleccionados.clear();
    document.getElementById("modal-generar-remito").hidden = true;
    cargarRemitos();
  });

  // abrirModalAbm no tiene un tipo de campo "solo texto" para listar los
  // envíos elegidos — se inserta a mano arriba de "Observaciones", mismo
  // truco que abrirModalCorregirEnvio() en liquidacion-clientes.js.
  const cont = document.getElementById("modal-abm-campos");
  cont.insertAdjacentHTML("afterbegin", `
    <div class="campo-span-completo texto-muted" style="margin-bottom:14px; max-height:180px; overflow-y:auto; font-size:13px; line-height:1.6;">
      ${elegidos.map(c => `${c.envios.tracking || "—"} · ${direccionDe(c.envios)}`).join("<br>")}
    </div>
  `);
}
document.getElementById("btn-generar-remito").addEventListener("click", abrirConfirmacionRemito);

// Fila de la tabla del PDF — mismos 5 campos en todos lados (candidatos,
// confirmación, detalle, reimpresión): Origen/Tracking/Fecha/Dirección/
// Último estado (pedido 2026-12-05, 2da vuelta).
function filaPdfDesdeCandidato(c){
  return { origen: c.envios.origen, tracking: c.envios.tracking, fecha: c.envios.fecha_mercadopacks, direccion: direccionDe(c.envios), estado: c.envios.estado };
}
function filaPdfDesdeDetalle(d){
  const envio = d.envios || {};
  return { origen: envio.origen, tracking: envio.tracking, fecha: envio.fecha_mercadopacks, direccion: direccionDe(envio), estado: envio.estado };
}

function renderHistorialRemitos(){
  let filas = stateRemitos.historial;
  if(stateRemitos.historialTienda) filas = filas.filter(r => r.cliente === stateRemitos.historialTienda);
  if(stateRemitos.historialEstado === "activo") filas = filas.filter(r => !r.anulado_en);
  if(stateRemitos.historialEstado === "anulado") filas = filas.filter(r => r.anulado_en);
  const q = stateRemitos.historialSearch;
  if(q) filas = filas.filter(r => (r.cliente || "").toLowerCase().includes(q));

  const tbody = document.getElementById("tabla-remitos-historial");
  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="5" class="sin-datos">Todavía no se generó ningún remito.</td></tr>`;
    return;
  }
  tbody.innerHTML = filas.map(r => `
    <tr${r.anulado_en ? ' class="texto-muted"' : ""}>
      <td>${formatearFechaHora(r.creado_en)}</td>
      <td>${tituloTexto(r.cliente) || "—"}</td>
      <td>${r.cantidad_envios}</td>
      <td>${r.anulado_en ? '<span class="badge gris">Anulado</span>' : '<span class="badge verde">Activo</span>'}</td>
      <td class="col-opciones">
        <button type="button" class="btn-icono-chico ver-remito" data-id="${r.id}" title="Ver detalle"><i data-lucide="eye"></i></button>
        ${r.anulado_en ? "" : `
        <button type="button" class="btn-icono-chico reimprimir-remito" data-id="${r.id}" title="Reimprimir PDF"><i data-lucide="printer"></i></button>
        <button type="button" class="btn-icono-chico anular-remito" data-id="${r.id}" title="Anular remito"><i data-lucide="x-circle"></i></button>`}
      </td>
    </tr>`).join("");
  lucide.createIcons();
}
document.getElementById("buscar-remitos-historial").addEventListener("input", (e)=>{
  stateRemitos.historialSearch = e.target.value.trim().toLowerCase();
  renderHistorialRemitos();
});

async function obtenerDetalleRemito(remitoId){
  const remito = stateRemitos.historial.find(r => r.id === remitoId);
  if(!remito) return null;
  const { data, error } = await sb.from("remito_detalle")
    .select(COLUMNAS_DETALLE_REMITO)
    .eq("remito_id", remitoId);
  if(error){ console.error("Error cargando detalle del remito:", error); await mostrarAviso("No se pudo cargar el detalle de ese remito."); return null; }
  return { remito, detalle: data || [] };
}

// Anula un remito ya generado: lo marca como anulado (no se borra, queda
// disponible para consultar) y revierte el estatus de sus envíos a
// 'recibido_planta', para que vuelvan a aparecer como candidatos.
// `fallidos_seguimiento_id` es preciso (un id_interno puede tener más de
// una fila, ej. duplicado); los remitos generados ANTES de este campo no
// lo tienen, así que para esos se revierte por id_interno + estatus
// 'devuelto_tienda' (fallback, documentado en la migración).
async function anularRemito(remitoId){
  const ok = await mostrarConfirmacion("¿Anular este remito? Los envíos que incluye van a volver a aparecer como pendientes de devolver a tienda.");
  if(!ok) return;

  const { data: detalle, error: errDetalle } = await sb.from("remito_detalle")
    .select("id_interno,fallidos_seguimiento_id")
    .eq("remito_id", remitoId);
  if(errDetalle){ console.error("Error leyendo detalle para anular:", errDetalle); await mostrarAviso("No se pudo anular el remito."); return; }

  const idsConFallidoId = (detalle || []).map(d => d.fallidos_seguimiento_id).filter(Boolean);
  const idsInternoSinFallidoId = (detalle || []).filter(d => !d.fallidos_seguimiento_id).map(d => d.id_interno);

  if(idsConFallidoId.length){
    const { error } = await sb.from("fallidos_seguimiento").update({ estatus: "recibido_planta" }).in("id", idsConFallidoId);
    if(error) console.error("Error revirtiendo fallidos_seguimiento por id:", error);
  }
  if(idsInternoSinFallidoId.length){
    const { error } = await sb.from("fallidos_seguimiento").update({ estatus: "recibido_planta" })
      .in("id_interno", idsInternoSinFallidoId).eq("estatus", "devuelto_tienda");
    if(error) console.error("Error revirtiendo fallidos_seguimiento por id_interno:", error);
  }

  const anuladoPor = stateSesion.perfil ? stateSesion.perfil.auth_user_id : null;
  const { error: errAnular } = await sb.from("remitos")
    .update({ anulado_en: new Date().toISOString(), anulado_por: anuladoPor })
    .eq("id", remitoId).is("anulado_en", null);
  if(errAnular){ console.error("Error anulando remito:", errAnular); await mostrarAviso("No se pudo anular el remito."); return; }

  await cargarRemitos();
}

document.getElementById("tabla-remitos-historial").addEventListener("click", async (e)=>{
  const btnVer = e.target.closest(".ver-remito");
  const btnReimprimir = e.target.closest(".reimprimir-remito");
  const btnAnular = e.target.closest(".anular-remito");
  if(!btnVer && !btnReimprimir && !btnAnular) return;
  const remitoId = Number((btnVer || btnReimprimir || btnAnular).dataset.id);

  if(btnAnular){ await anularRemito(remitoId); return; }

  const resultado = await obtenerDetalleRemito(remitoId);
  if(!resultado) return;
  const { remito, detalle } = resultado;

  if(btnReimprimir){
    await generarPdfRemito({ remito, filas: detalle.map(filaPdfDesdeDetalle) });
    return;
  }
  // abrirModalAbm no tiene un modo "solo lectura" (el botón "Guardar"
  // siempre está) — en vez de ocultarlo a mano (modal-abm es un singleton
  // compartido por TODA la app; si algo interrumpe el flujo antes de
  // restaurarlo, el botón quedaría oculto para cualquier otro modal del
  // sistema), se lo deja como un "Cerrar" de hecho: el onGuardar de este
  // modal no escribe nada.
  abrirModalAbm(`Remito ${remitoId} — ${tituloTexto(remito.cliente)}${remito.anulado_en ? " (Anulado)" : ""}`, [], {}, async ()=>{});
  const cont = document.getElementById("modal-abm-campos");
  cont.insertAdjacentHTML("afterbegin", `
    <div class="campo-span-completo texto-muted" style="font-size:13px; line-height:1.6;">
      <div style="margin-bottom:8px;">${formatearFechaHora(remito.creado_en)} · ${detalle.length} envío${detalle.length === 1 ? "" : "s"}${remito.observaciones ? ` · ${remito.observaciones}` : ""}</div>
      ${detalle.map(d => { const f = filaPdfDesdeDetalle(d); return `${f.tracking || "—"} · ${f.direccion}`; }).join("<br>")}
    </div>
  `);
});
