// Módulo Colectas (pedido 2026-12-09/10, rediseño 2026-12-17): submenú
// "Seguimiento" — operación del día (equivalente a "Registro_Colectas" de
// la planilla vieja). Pantalla operativa "en vivo" (excepción explícita a
// la regla de "nunca inline editable", mismo criterio que Asistencia).
//
// Pedido 2026-12-17: layout en 2 columnas (listado de cards a la
// izquierda, mapa a la derecha — antes el listado era una tabla por
// chofer, agrupada, con el mapa arriba de todo). El botón "Agregar colecta
// extra" pasa de estar DENTRO de cada grupo de chofer (el chofer quedaba
// implícito) a uno solo arriba de la lista, con su propio selector de
// Repartidor en el modal (ya no hay grupos de los que heredar ese dato).
import { sb } from "../core/supabase.js";
import { tituloTexto } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { fechaART } from "../core/fechas.js";
import { cargarChoferesActivos, obtenerChoferesActivos } from "../admin/colectas-asignacion.js";
import { crearComboGenerico, crearPopoverGenerico, agregarOpcionesCombo } from "../ui/combos.js";
import { abrirCorreccionUbicacion } from "../ui/mapa-correccion.js";

let fechaActual = null;
let filas = []; // colectas_diarias del día, con chofer/dirección ya resueltos
let colectasActivasParaExtra = []; // clientes_colectas activas, para el combo de "extra"
let busqueda = "";
let colectaDiariaEditandoId = null;
let filtros = { chofer: "", estado: "", tienda: "" };

// ----- Geocoding de direcciones cargadas a mano (pedido 2026-12-18) -----
// Mismo criterio que `colectas-planificacion.js`/`scripts/geocodificar_colectas.py`
// (ver ahí el detalle de por qué hace falta el filtro de país + la caja de
// Buenos Aires): una colecta "extra" con dirección libre no tiene fila en
// clientes_colectas de la cual heredar lat/lng, así que se geocodifica acá
// mismo al guardar y se la graba en su propia fila (columnas agregadas en
// `2026-12-18_colectas_diarias_lat_lng_manual.sql`).
const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const BUENOS_AIRES_BBOX = { lat_min: -36.8, lat_max: -33.0, lon_min: -61.5, lon_max: -57.0 };

function dentroDeBuenosAires(lat, lon){
  return lat >= BUENOS_AIRES_BBOX.lat_min && lat <= BUENOS_AIRES_BBOX.lat_max
    && lon >= BUENOS_AIRES_BBOX.lon_min && lon <= BUENOS_AIRES_BBOX.lon_max;
}

async function geocodificarDireccion(direccion){
  const params = new URLSearchParams({ q: `${direccion}, Argentina`, format: "json", limit: "5", countrycodes: "ar" });
  try {
    const resp = await fetch(`${NOMINATIM_URL}?${params}`);
    if(!resp.ok) return null;
    const resultados = await resp.json();
    for(const r of resultados){
      const lat = parseFloat(r.lat), lon = parseFloat(r.lon);
      if(dentroDeBuenosAires(lat, lon)) return { lat, lon };
    }
  } catch(err){ console.error("Error geocodificando:", err); }
  return null;
}

// ----- Mapa (Leaflet + OSM, pedido 2026-12-16/17) -----
// Las colectas_diarias no tienen lat/lng propia (es un snapshot de
// dirección/monto, no de ubicación) -- se las resuelve por `did_cliente` +
// `direccion` contra `clientes_colectas` (geocodificada aparte, ver
// `scripts/geocodificar_colectas.py` o al guardar en Planificación). Una
// colecta "extra" o cuya dirección no esté geocodificada todavía
// simplemente no muestra pin.
//
// Pedido 2026-12-17: el mapa solo muestra PENDIENTES (al marcar "Llegó" el
// pin desaparece) y, si una misma tienda tiene 2+ colectas en el mismo
// punto (mismo lat/lng), se agrupan en UN solo marcador cuyo popup lista
// cada horario por separado -- si no, los pines quedarían apilados uno
// arriba del otro, indistinguibles.
let mapaColectas = null;
let marcadoresColectas = [];
let colectasPorDidYDireccion = {}; // clave `${did}|${direccion}` -> {latitud, longitud}
// Pedido 2026-12-17: tildar/destildar "Llegó" no debe hacer zoom in/out --
// `fitBounds` (ajustar la vista a los puntos) solo corre una vez por
// fecha cargada (primera vez que hay puntos para esa fecha), no en cada
// re-render del mapa. Se reactiva al cambiar de fecha o al entrar a la
// pantalla.
let necesitaAjustarVistaMapa = true;

async function cargarUbicacionesColectas(){
  const { data, error } = await sb.from("clientes_colectas")
    .select("did_cliente,direccion,latitud,longitud")
    .not("latitud", "is", null).not("longitud", "is", null);
  if(error){ console.error("Error cargando ubicaciones de colectas:", error); return; }
  colectasPorDidYDireccion = {};
  (data || []).forEach(c => {
    colectasPorDidYDireccion[`${c.did_cliente}|${c.direccion}`] = { lat: c.latitud, lng: c.longitud };
  });
}

function renderMapa(){
  const cont = document.getElementById("mapa-colectas-seguimiento");
  if(!cont || typeof L === "undefined") return; // Leaflet no cargó (CDN caído) -- no romper el resto de la pantalla.

  if(!mapaColectas){
    mapaColectas = L.map(cont, {
      maxBounds: [[BUENOS_AIRES_BBOX.lat_min, BUENOS_AIRES_BBOX.lon_min], [BUENOS_AIRES_BBOX.lat_max, BUENOS_AIRES_BBOX.lon_max]],
      maxBoundsViscosity: 1.0,
    }).setView([-34.6037, -58.3816], 10); // Buenos Aires por defecto, no se puede panear/alejar fuera de esta caja
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19,
    }).addTo(mapaColectas);
  }

  marcadoresColectas.forEach(m => mapaColectas.removeLayer(m));
  marcadoresColectas = [];

  // Agrupar por coordenada (redondeada a ~1m) -- varias colectas de la
  // misma tienda a distintos horarios comparten punto.
  const porPunto = {};
  filas.filter(f => !f.llego).forEach(f => {
    // Lat/lng propia primero (colectas con dirección cargada a mano,
    // geocodificadas al guardar -- ver `geocodificarDireccion`); si no
    // tiene, resolver por `did_cliente+direccion` contra clientes_colectas
    // (colectas planificadas, geocodificadas en Planificación).
    const ubic = (f.latitud != null && f.longitud != null)
      ? { lat: f.latitud, lng: f.longitud }
      : colectasPorDidYDireccion[`${f.did_cliente}|${f.direccion}`];
    if(!ubic) return; // sin geocodificar todavía -- no muestra pin.
    // Un geocoding mal resuelto (fuera de Buenos Aires) no debe mostrar
    // pin ni, sobre todo, entrar al fitBounds -- un solo punto lejano
    // corría toda la vista del mapa (pedido 2026-12-18).
    if(!dentroDeBuenosAires(ubic.lat, ubic.lng)) return;
    const clave = `${ubic.lat.toFixed(5)}|${ubic.lng.toFixed(5)}`;
    (porPunto[clave] = porPunto[clave] || { lat: ubic.lat, lng: ubic.lng, colectas: [] }).colectas.push(f);
  });

  const puntos = [];
  Object.values(porPunto).forEach(p => {
    const marker = L.circleMarker([p.lat, p.lng], {
      radius: p.colectas.length > 1 ? 11 : 9, color: "#fff", weight: 2, fillColor: "#c0392b", fillOpacity: 1,
    }).addTo(mapaColectas);
    const items = p.colectas
      .slice()
      .sort((a, b) => (a.hora_colecta || "").localeCompare(b.hora_colecta || ""))
      .map(f => `${f.hora_colecta ? f.hora_colecta.slice(0, 5) : "Sin hora"} — ${f.choferes_roster ? tituloTexto(f.choferes_roster.nombre) : "Sin asignar"}`)
      .join("<br>");
    marker.bindPopup(`<strong>${tituloTexto(p.colectas[0].direccion)}</strong><br>${items}`);
    marcadoresColectas.push(marker);
    puntos.push([p.lat, p.lng]);
  });

  if(puntos.length && necesitaAjustarVistaMapa){
    mapaColectas.fitBounds(puntos, { padding: [30, 30], maxZoom: 14 });
    necesitaAjustarVistaMapa = false;
  }
  // Si no hay ningún punto pendiente geocodificado, el mapa se queda
  // centrado en Buenos Aires (mejor que un mapa en blanco/roto).
  setTimeout(()=> mapaColectas.invalidateSize(), 0); // el <div> puede medir 0 hasta que la vista deja de estar `hidden`.
}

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
export function diaCorresponde(diasTexto, fechaDate){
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
  await Promise.all([cargarUbicacionesColectas(), cargarChoferesActivos()]); // tienen que terminar ANTES del primer render/renderMapa (dentro de cargarDelDia).
  await cargarDelDia();
}

async function cargarDelDia(){
  const { data, error } = await sb.from("colectas_diarias")
    .select("id,chofer_id,did_cliente,direccion,turno,hora_colecta,llego,hora_llegada,monto,extra,observacion,latitud,longitud,choferes_roster(nombre),lightdata_clientes(nombre_fantasia)")
    .eq("fecha", fechaActual)
    .order("hora_colecta");
  if(error){ console.error("Error cargando colectas_diarias:", error); return; }
  filas = data || [];
  inicializarFiltrosColectasSeguimiento();
  render();
  renderMapa();
}

// ----- Filtros (popover "Filtrar": Repartidor/Estado) -----
// `crearPopoverGenerico`/`crearComboGenerico` enganchan un listener nuevo
// cada vez que se llaman -- si se llamaran en cada `cargarDelDia()` (que
// corre muchas veces: cambiar de fecha, tildar "Llegó", editar, borrar,
// agregar) se irían ACUMULANDO listeners sobre el mismo botón "Filtrar",
// y cada click dispararía todos a la vez -- abre/cierra/abre/cierra en el
// mismo evento, efecto neto "no hace nada" (bug real 2026-12-17). Por eso
// el registro de listeners va DENTRO del guard de "una sola vez"; lo que
// sí tiene que repetirse en cada carga (repoblar opciones de Repartidor,
// que puede cambiar de un día a otro) va afuera.
let filtrosColectasSeguimientoListos = false;
function inicializarFiltrosColectasSeguimiento(){
  if(!filtrosColectasSeguimientoListos){
    filtrosColectasSeguimientoListos = true;
    crearPopoverGenerico("popover-filtros-colectas-seguimiento");
    crearComboGenerico("combo-estado-colectas-seguimiento", (valor)=>{ filtros.estado = valor; render(); });
    crearComboGenerico("combo-chofer-colectas-seguimiento", (valor)=>{ filtros.chofer = valor; render(); });
    crearComboGenerico("combo-tienda-colectas-seguimiento", (valor)=>{ filtros.tienda = valor; render(); });
  }

  const listaChofer = document.querySelector("#combo-chofer-colectas-seguimiento .combo-filtro-lista");
  listaChofer.innerHTML = `<li data-valor="" aria-selected="${!filtros.chofer}">Todos</li>`;
  const choferesUnicos = [...new Map(filas.filter(f => f.chofer_id).map(f => [f.chofer_id, f.choferes_roster])).entries()]
    .map(([id, c]) => ({ valor: String(id), texto: tituloTexto(c.nombre) }))
    .sort((a, b) => a.texto.localeCompare(b.texto));
  agregarOpcionesCombo("combo-chofer-colectas-seguimiento", choferesUnicos);

  const listaTienda = document.querySelector("#combo-tienda-colectas-seguimiento .combo-filtro-lista");
  listaTienda.innerHTML = `<li data-valor="" aria-selected="${!filtros.tienda}">Todas</li>`;
  const tiendasUnicas = [...new Map(filas.filter(f => f.did_cliente).map(f => [f.did_cliente, f.lightdata_clientes])).entries()]
    .map(([did, c]) => ({ valor: String(did), texto: tituloTexto((c && c.nombre_fantasia) || "") }))
    .sort((a, b) => a.texto.localeCompare(b.texto));
  agregarOpcionesCombo("combo-tienda-colectas-seguimiento", tiendasUnicas);
}

// Pedido 2026-12-17: las que ya llegaron se "pliegan" debajo de las
// pendientes (acordeón, cerrado por defecto) en vez de mezclarse en la
// misma lista -- lo que importa en el momento operativo es qué falta.
let mostrarLlegados = false;

function tarjetaColecta(f){
  const pendiente = !f.llego;
  const direccionTexto = tituloTexto(f.direccion);
  const nombreTienda = tituloTexto((f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "") || (f.did_cliente ? direccionTexto : "Particular");
  const chofer = f.choferes_roster ? tituloTexto(f.choferes_roster.nombre) : "Sin asignar";
  const hora = f.hora_colecta ? f.hora_colecta.slice(0, 5) : "Sin hora";
  const horaLlegada = f.llego && f.hora_llegada ? new Date(f.hora_llegada).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" }) : null;
  return `
    <div class="colecta-item-seguimiento ${pendiente ? "pendiente" : "llegada"}" data-id="${f.id}">
      <div class="colecta-item-cabecera">
        <strong title="${nombreTienda}">${nombreTienda}</strong>
        <span class="colecta-item-iconos">
          <button type="button" class="btn-icono-chico btn-llego-colecta ${pendiente ? "pendiente" : "llegada"}" data-id="${f.id}" data-llego="${f.llego}" title="${pendiente ? "Marcar llegó" : "Marcar pendiente"}"><i data-lucide="${pendiente ? "check" : "check-circle-2"}"></i></button>
          <button type="button" class="btn-icono-chico btn-ubicacion-colecta-diaria" data-id="${f.id}" title="Corregir ubicación en el mapa"><i data-lucide="map-pin"></i></button>
          <button type="button" class="btn-icono-chico btn-editar-colecta-diaria" data-id="${f.id}" title="Editar"><i data-lucide="pencil"></i></button>
          <button type="button" class="btn-icono-chico btn-eliminar-colecta-diaria" data-id="${f.id}" title="Eliminar"><i data-lucide="trash-2"></i></button>
        </span>
      </div>
      <div class="colecta-item-direccion celda-texto-solo" title="${direccionTexto}">${direccionTexto}${f.extra ? ' <span class="badge gris">Extra</span>' : ""}${!f.did_cliente ? ' <span class="badge gris">Sin tienda registrada</span>' : ""}</div>
      <div class="colecta-item-datos">
        <span class="dato"><i data-lucide="clock"></i>${horaLlegada ? `Llegó ${horaLlegada}` : hora}</span>
        <span class="dato"><i data-lucide="user"></i>${chofer}</span>
        <span class="dato"><i data-lucide="circle-dollar-sign"></i>$ ${Number(f.monto).toLocaleString("es-AR", { minimumFractionDigits: 2 })}</span>
      </div>
    </div>`;
}

function render(){
  const total = filas.length;
  const llegaron = filas.filter(f => f.llego).length;
  document.getElementById("resumen-colectas-seguimiento").textContent =
    total ? `${llegaron}/${total} colectas llegadas` : "Sin colectas generadas para este día.";

  const cont = document.getElementById("lista-colectas-seguimiento");
  if(!filas.length){
    cont.innerHTML = `<div class="sin-datos">Sin colectas generadas para este día — tocá "Generar colectas de hoy" o "Agregar colecta".</div>`;
    return;
  }
  const q = busqueda;
  let filasFiltradas = filas;
  if(q){
    filasFiltradas = filasFiltradas.filter(f =>
      (f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia || "").toLowerCase().includes(q) ||
      (f.direccion || "").toLowerCase().includes(q) ||
      (f.choferes_roster && f.choferes_roster.nombre || "").toLowerCase().includes(q)
    );
  }
  if(filtros.chofer) filasFiltradas = filasFiltradas.filter(f => String(f.chofer_id) === filtros.chofer);
  if(filtros.estado) filasFiltradas = filasFiltradas.filter(f => (filtros.estado === "llegada") === !!f.llego);
  if(filtros.tienda) filasFiltradas = filasFiltradas.filter(f => String(f.did_cliente) === filtros.tienda);
  if(!filasFiltradas.length){
    cont.innerHTML = `<div class="sin-datos">Sin resultados para los filtros aplicados.</div>`;
    return;
  }

  const porHora = (a, b) => (a.hora_colecta || "99:99").localeCompare(b.hora_colecta || "99:99");
  const pendientes = filasFiltradas.filter(f => !f.llego).sort(porHora);
  const llegadas = filasFiltradas.filter(f => f.llego).sort(porHora);

  let html = pendientes.length
    ? pendientes.map(tarjetaColecta).join("")
    : `<div class="sin-datos">No hay colectas pendientes.</div>`;
  if(llegadas.length){
    html += `
      <button type="button" class="btn-toggle-llegados-colectas ${mostrarLlegados ? "abierto" : ""}" id="btn-toggle-llegados-colectas">
        <i data-lucide="chevron-down"></i>Llegaron (${llegadas.length})
      </button>
      <div class="colectas-llegadas-contenedor" ${mostrarLlegados ? "" : "hidden"}>${llegadas.map(tarjetaColecta).join("")}</div>`;
  }
  cont.innerHTML = html;
  lucide.createIcons();
}

async function generarColectasDelDia(){
  const fecha = fechaActual;
  const fechaDate = new Date(fecha + "T00:00:00");

  const { data: asignaciones, error } = await sb.from("colectas_asignacion")
    .select("id,precio,chofer_id,clientes_colectas_id,clientes_colectas(did_cliente,direccion,turno,dias,hora,activo)")
    .eq("activo", true);
  if(error){ console.error("Error cargando colectas_asignacion:", error); await mostrarAviso("No se pudo generar."); return; }

  // Pedido 2026-12-16: el modo de pago es una característica del CHOFER,
  // no tiene nada que ver con el turno de la colecta (el turno es solo una
  // etiqueta horaria -- Mañana/Tarde -- ajena al pago). Antes se cruzaba
  // por chofer+turno; ahora se resuelve por chofer solamente, tomando el
  // primer `modo_pago_colecta` cargado entre todos los turnos de ese
  // chofer (un chofer puede tener varios turnos configurados, pero el
  // modo de pago de colectas es uno solo por chofer en la práctica).
  const { data: turnosChofer, error: errTurnos } = await sb.from("choferes_roster_turno").select("chofer_id,modo_pago_colecta");
  if(errTurnos) console.error("Error cargando choferes_roster_turno:", errTurnos);
  const modoPagoPorChofer = {};
  (turnosChofer || []).forEach(t => {
    if(t.modo_pago_colecta && !modoPagoPorChofer[t.chofer_id]) modoPagoPorChofer[t.chofer_id] = t.modo_pago_colecta;
  });

  const candidatas = (asignaciones || []).filter(a => a.clientes_colectas && a.clientes_colectas.activo && diaCorresponde(a.clientes_colectas.dias, fechaDate));

  // Modo "por día": se le paga una sola vez por día, sin importar cuántas
  // colectas tenga ese turno -- se le asigna el monto a la primera
  // (ordenada por hora) y 0 a las demás del mismo chofer+modo "dia" ese
  // día; "por punto" cobra el precio en cada colecta.
  candidatas.sort((a, b) => (a.clientes_colectas.hora || "").localeCompare(b.clientes_colectas.hora || ""));
  const yaPagoDiaPorChofer = new Set();
  const payload = candidatas.map(a => {
    const modo = modoPagoPorChofer[a.chofer_id] || "punto";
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
  necesitaAjustarVistaMapa = true;
  cargarDelDia();
});
document.getElementById("btn-generar-colectas-dia").addEventListener("click", generarColectasDelDia);

document.getElementById("buscar-colectas-seguimiento").addEventListener("input", (e)=>{
  busqueda = e.target.value.trim().toLowerCase();
  render();
});

document.getElementById("lista-colectas-seguimiento").addEventListener("click", async (e)=>{
  const btnToggle = e.target.closest(".btn-toggle-llegados-colectas");
  if(btnToggle){
    mostrarLlegados = !mostrarLlegados;
    render();
    return;
  }
  const btnLlego = e.target.closest(".btn-llego-colecta");
  if(btnLlego){
    const id = Number(btnLlego.dataset.id);
    const llego = btnLlego.dataset.llego !== "true"; // toggle
    const { error } = await sb.from("colectas_diarias").update({ llego, hora_llegada: llego ? new Date().toISOString() : null }).eq("id", id);
    if(error){ console.error(error); await mostrarAviso("No se pudo guardar."); return; }
    await cargarDelDia();
    return;
  }
  const btnUbicacion = e.target.closest(".btn-ubicacion-colecta-diaria");
  if(btnUbicacion){
    const id = Number(btnUbicacion.dataset.id);
    const fila = filas.find(f => f.id === id);
    if(!fila) return;
    const ubic = (fila.latitud != null && fila.longitud != null)
      ? { lat: fila.latitud, lng: fila.longitud }
      : colectasPorDidYDireccion[`${fila.did_cliente}|${fila.direccion}`];
    abrirCorreccionUbicacion({
      lat: ubic ? ubic.lat : null, lng: ubic ? ubic.lng : null, direccion: tituloTexto(fila.direccion),
      onGuardar: async (lat, lng)=>{
        const { error } = await sb.from("colectas_diarias").update({ latitud: lat, longitud: lng }).eq("id", id);
        if(error){ console.error("Error guardando ubicación corregida:", error); await mostrarAviso("No se pudo guardar la ubicación."); return; }
        await cargarDelDia();
      },
    });
    return;
  }
  const btnEditar = e.target.closest(".btn-editar-colecta-diaria");
  if(btnEditar){
    abrirEdicionColectaDiaria(Number(btnEditar.dataset.id));
    return;
  }
  const btnEliminar = e.target.closest(".btn-eliminar-colecta-diaria");
  if(btnEliminar){
    const id = Number(btnEliminar.dataset.id);
    const ok = await mostrarConfirmacion("¿Eliminar esta colecta del día? Esta acción no se puede deshacer.");
    if(!ok) return;
    const { error } = await sb.from("colectas_diarias").delete().eq("id", id);
    if(error){ console.error(error); await mostrarAviso("No se pudo eliminar."); return; }
    await cargarDelDia();
  }
});

function abrirEdicionColectaDiaria(id){
  const fila = filas.find(f => f.id === id);
  if(!fila) return;
  colectaDiariaEditandoId = id;
  document.getElementById("colecta-diaria-hora").value = fila.hora_colecta ? fila.hora_colecta.slice(0, 5) : "";
  document.getElementById("colecta-diaria-precio").value = fila.monto;
  document.getElementById("colecta-diaria-observacion").value = fila.observacion || "";
  const selChofer = document.getElementById("colecta-diaria-chofer");
  selChofer.innerHTML = `<option value="">— Sin asignar —</option>` + obtenerChoferesActivos()
    .map(c => `<option value="${c.id}" ${fila.chofer_id === c.id ? "selected" : ""}>${tituloTexto(c.nombre)}</option>`).join("");
  document.getElementById("modal-colecta-diaria-editar").hidden = false;
}
document.getElementById("btn-cancelar-colecta-diaria-editar").addEventListener("click", ()=>{
  document.getElementById("modal-colecta-diaria-editar").hidden = true;
  colectaDiariaEditandoId = null;
});
document.getElementById("modal-colecta-diaria-editar").addEventListener("click", (e)=>{
  if(e.target.id === "modal-colecta-diaria-editar"){
    document.getElementById("modal-colecta-diaria-editar").hidden = true;
    colectaDiariaEditandoId = null;
  }
});
document.getElementById("btn-guardar-colecta-diaria-editar").addEventListener("click", async ()=>{
  if(!colectaDiariaEditandoId) return;
  const hora = document.getElementById("colecta-diaria-hora").value || null;
  const choferId = Number(document.getElementById("colecta-diaria-chofer").value) || null;
  const monto = parseFloat(document.getElementById("colecta-diaria-precio").value);
  const observacion = document.getElementById("colecta-diaria-observacion").value.trim() || null;
  if(!(monto >= 0)){ await mostrarAviso("El precio no es válido."); return; }

  const btn = document.getElementById("btn-guardar-colecta-diaria-editar");
  btn.disabled = true;
  try {
    const { error } = await sb.from("colectas_diarias")
      .update({ hora_colecta: hora, chofer_id: choferId, monto, observacion })
      .eq("id", colectaDiariaEditandoId);
    if(error){ console.error(error); await mostrarAviso("No se pudo guardar."); return; }
    document.getElementById("modal-colecta-diaria-editar").hidden = true;
    colectaDiariaEditandoId = null;
    await cargarDelDia();
  } finally {
    btn.disabled = false;
  }
});

function aplicarModoDireccionLibreColectaExtra(){
  const libre = document.getElementById("colecta-extra-direccion-libre").checked;
  document.getElementById("campo-colecta-extra-origen").hidden = libre;
  document.getElementById("campo-colecta-extra-direccion-manual").hidden = !libre;
}
document.getElementById("colecta-extra-direccion-libre").addEventListener("change", aplicarModoDireccionLibreColectaExtra);

// Combo de Repartidor con buscador (mismo componente que el resto del
// sistema -- `crearComboGenerico` agrega el buscador solo a partir de 8
// opciones). El valor elegido se guarda en esta variable (no hay <select>
// nativo del que leer `.value`) -- se resetea a "" cada vez que se abre
// el modal para no arrastrar la elección anterior.
let choferExtraSeleccionado = "";
let comboColectaExtraChoferListo = false;

document.getElementById("btn-agregar-colecta-extra").addEventListener("click", async ()=>{
  const listaChoferExtra = document.querySelector("#combo-colecta-extra-chofer .combo-filtro-lista");
  listaChoferExtra.innerHTML = `<li data-valor="" aria-selected="true">— Elegir —</li>`;
  agregarOpcionesCombo("combo-colecta-extra-chofer", obtenerChoferesActivos()
    .map(c => ({ valor: String(c.id), texto: tituloTexto(c.nombre) }))
    .sort((a, b) => a.texto.localeCompare(b.texto)));
  choferExtraSeleccionado = "";
  document.querySelector("#combo-colecta-extra-chofer .combo-filtro-btn").textContent = "— Elegir —";
  if(!comboColectaExtraChoferListo){
    comboColectaExtraChoferListo = true;
    crearComboGenerico("combo-colecta-extra-chofer", (valor)=>{ choferExtraSeleccionado = valor; });
  }

  if(!colectasActivasParaExtra.length){
    const { data, error } = await sb.from("clientes_colectas")
      .select("id,did_cliente,direccion,localidad,turno,lightdata_clientes(nombre_fantasia)")
      .eq("activo", true).order("direccion");
    if(error){ console.error(error); await mostrarAviso("No se pudo cargar el listado de tiendas."); return; }
    colectasActivasParaExtra = data || [];
  }
  // Una misma dirección puede tener más de una fila (un turno/chofer
  // distinto cada una) -- en este combo solo importa elegir el lugar, así
  // que se muestra una sola vez por dirección (pedido 2026-12-17).
  const direccionesVistas = new Set();
  const opcionesOrigen = colectasActivasParaExtra.filter(c => {
    if(direccionesVistas.has(c.direccion)) return false;
    direccionesVistas.add(c.direccion);
    return true;
  });
  const selOrigen = document.getElementById("colecta-extra-origen");
  selOrigen.innerHTML = `<option value="">— Elegir —</option>` + opcionesOrigen
    .map(c => `<option value="${c.id}">${tituloTexto((c.lightdata_clientes && c.lightdata_clientes.nombre_fantasia) || "Particular")} — ${tituloTexto(c.direccion)}</option>`).join("");
  document.getElementById("colecta-extra-hora").value = "";
  document.getElementById("colecta-extra-precio").value = "";
  document.getElementById("colecta-extra-direccion-libre").checked = false;
  document.getElementById("colecta-extra-direccion-manual").value = "";
  document.getElementById("colecta-extra-direccion-estado-mapa").textContent = "";
  aplicarModoDireccionLibreColectaExtra();
  document.getElementById("modal-colecta-extra").hidden = false;
});
document.getElementById("btn-cancelar-colecta-extra").addEventListener("click", ()=>{
  document.getElementById("modal-colecta-extra").hidden = true;
});
document.getElementById("modal-colecta-extra").addEventListener("click", (e)=>{
  if(e.target.id === "modal-colecta-extra") document.getElementById("modal-colecta-extra").hidden = true;
});
document.getElementById("btn-guardar-colecta-extra").addEventListener("click", async ()=>{
  const choferId = Number(choferExtraSeleccionado) || null;
  const precio = parseFloat(document.getElementById("colecta-extra-precio").value);
  const direccionLibre = document.getElementById("colecta-extra-direccion-libre").checked;
  if(!choferId){ await mostrarAviso("Elegí un repartidor."); return; }
  if(!(precio >= 0)){ await mostrarAviso("El precio es obligatorio."); return; }

  let payload;
  if(direccionLibre){
    const direccionManual = document.getElementById("colecta-extra-direccion-manual").value.trim();
    if(!direccionManual){ await mostrarAviso("Cargá la dirección."); return; }
    const estadoMapa = document.getElementById("colecta-extra-direccion-estado-mapa");
    estadoMapa.textContent = "Verificando ubicación en el mapa…";
    const ubic = await geocodificarDireccion(direccionManual);
    estadoMapa.textContent = ubic ? "✓ Ubicada en el mapa." : "⚠ No pudimos ubicarla en el mapa (se guarda igual, sin pin hasta corregirla).";
    payload = { did_cliente: null, direccion: direccionManual, turno: null, latitud: ubic ? ubic.lat : null, longitud: ubic ? ubic.lon : null };
  } else {
    const colectaId = Number(document.getElementById("colecta-extra-origen").value) || null;
    if(!colectaId){ await mostrarAviso("Elegí una tienda/dirección, o tildá \"Dirección no registrada\"."); return; }
    const colecta = colectasActivasParaExtra.find(c => c.id === colectaId);
    payload = { did_cliente: colecta.did_cliente, direccion: colecta.direccion, turno: colecta.turno };
  }

  const btn = document.getElementById("btn-guardar-colecta-extra");
  btn.disabled = true;
  try {
    const hora = document.getElementById("colecta-extra-hora").value || null;
    const { error } = await sb.from("colectas_diarias").insert({
      fecha: fechaActual, colectas_asignacion_id: null, chofer_id: choferId, ...payload,
      hora_colecta: hora, monto: precio, extra: true,
    });
    if(error){ console.error(error); await mostrarAviso("No se pudo agregar."); return; }
    document.getElementById("modal-colecta-extra").hidden = true;
    await cargarDelDia();
  } finally {
    btn.disabled = false;
  }
});
