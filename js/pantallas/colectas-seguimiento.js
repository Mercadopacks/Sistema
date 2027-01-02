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
import { fechaART, limiteDiaART, diaSiguienteStr } from "../core/fechas.js";
import { cargarChoferesActivos, obtenerChoferesActivos } from "../admin/colectas-asignacion.js";
import { crearComboGenerico, crearPopoverGenerico, agregarOpcionesCombo } from "../ui/combos.js";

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
// Ver el comentario completo en `colectas-planificacion.js` -- la caja
// vieja (lat hasta -33.0) llegaba hasta Gualeguaychú (Entre Ríos) y dejó
// pasar un geocode mal resuelto ahí; esta caja nueva, más ajustada, se
// usa acá TAMBIÉN para el `maxBounds` del mapa (ver `renderMapa` más
// abajo) -- el usuario no podía hacer zoom hacia ese punto mal ubicado
// porque el mapa lo empujaba de vuelta a Buenos Aires, que es la
// restricción correcta una vez que el punto fantasma se borra (no hay
// nada real que mirar ahí).
const BUENOS_AIRES_BBOX = { lat_min: -35.3, lat_max: -34.2, lon_min: -59.3, lon_max: -57.85 };

function dentroDeBuenosAires(lat, lon){
  return lat >= BUENOS_AIRES_BBOX.lat_min && lat <= BUENOS_AIRES_BBOX.lat_max
    && lon >= BUENOS_AIRES_BBOX.lon_min && lon <= BUENOS_AIRES_BBOX.lon_max;
}

function provinciaValida(address){
  if(!address) return true;
  const prov = address.state || "";
  return !prov || prov === "Buenos Aires" || prov === "Ciudad Autónoma de Buenos Aires";
}

// Ver el comentario completo en `colectas-planificacion.js` -- mismo
// problema (direccion trae piso/depto/observaciones mezclados, ruido para
// el geocoder), misma limpieza, duplicada acá para esta colecta "extra".
const RUIDO_GEOCODING = [
  /\(([^)]*)\)/g,
  /\b(piso|p\.?)\s*[a-z0-9]+\b/gi,
  /\b(depto|dpto|dto)\.?\s*[a-z0-9]*\b/gi,
  /\b(oficina|of)\.?\s*[a-z0-9]*\b/gi,
  /\blocal\s*[a-z0-9]+\b/gi,
  /\buf\s*[a-z0-9]+\b/gi,
  /\btimbre\s*[a-z0-9]*\b/gi,
  /\bporter[oa]\s*[a-z0-9]*\b/gi,
];
function limpiarDireccionGeocoding(direccion){
  let limpia = direccion || "";
  RUIDO_GEOCODING.forEach(re => { limpia = limpia.replace(re, " "); });
  return limpia.replace(/[,\s]+/g, " ").replace(/^[\s,-]+|[\s,-]+$/g, "").trim() || direccion;
}

async function geocodificarDireccion(direccion){
  const params = new URLSearchParams({ q: `${limpiarDireccionGeocoding(direccion)}, Argentina`, format: "json", limit: "5", countrycodes: "ar", addressdetails: "1" });
  try {
    const resp = await fetch(`${NOMINATIM_URL}?${params}`);
    if(!resp.ok) return null;
    const resultados = await resp.json();
    for(const r of resultados){
      const lat = parseFloat(r.lat), lon = parseFloat(r.lon);
      if(dentroDeBuenosAires(lat, lon) && provinciaValida(r.address)) return { lat, lon };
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

// ----- Estado "Colectado" (pedido 2026-12-18, afinado el mismo día) -----
// `colectas_diarias.llego` es una acción MANUAL (el chofer ya entregó en
// depósito) -- "Colectado" es un estado INTERMEDIO, informativo, que sale
// solo de `envios.fecha_colecta` (lightdata ya escaneó el paquete en la
// tienda, pero todavía no llegó a depósito).
//
// Primera versión (solo did_cliente + hora más cercana) se quedaba corta
// en 2 casos reales que el usuario marcó explícitamente:
//   1) la misma tienda, mismo horario, con 2 CHOFERES distintos
//      (ej. Mix Store 08:00 -> Juan, Mix Store 08:00 -> Pedro) -- sin más
//      dato, "la pasada más cercana" podía quedar pegada al turno
//      equivocado.
//   2) la misma tienda con 2 SUCURSALES/direcciones distintas, mismo
//      horario, cada una con su propio chofer -- mismo problema.
// La solución para ambos casos es la MISMA: `envios.chofer_lightdata_id`
// ya registra qué chofer retiró cada paquete (ver mismo campo usado en
// `fallidos.js`/`envios-listado.js`) -- cruzando chofer, no hace falta
// conocer la dirección exacta del retiro: 2 choferes distintos nunca se
// confunden entre sí, estén en la misma tienda o en sucursales distintas.
//
// Además (pedido explícito): una tienda con VARIOS turnos en el día
// (08:00, 11:00, 13:00) valida cada uno contra una VENTANA horaria propia
// -- [su hora, la hora del turno siguiente de esa tienda) y el último
// turno queda abierto hasta fin de día -- para no "pisar" la colecta
// siguiente con una pasada que en realidad correspondía a otro turno más
// tardío.
function minutosDeHora(horaTexto){
  if(!horaTexto) return null;
  const [h, m] = horaTexto.split(":").map(Number);
  return h * 60 + m;
}

let lightdataIdPorChofer = {}; // choferes_roster.lightdata_id -> choferes_roster.id

async function cargarColectadoLightdata(){
  const [{ data: envios, error }, { data: roster, error: errRoster }] = await Promise.all([
    sb.from("envios")
      .select("did_cliente,fecha_colecta,chofer_lightdata_id")
      .not("fecha_colecta", "is", null)
      .gte("fecha_colecta", limiteDiaART(fechaActual))
      .lt("fecha_colecta", limiteDiaART(diaSiguienteStr(fechaActual))),
    sb.from("choferes_roster").select("id,lightdata_id").not("lightdata_id", "is", null),
  ]);
  if(error){ console.error("Error cargando fecha_colecta de envíos:", error); return []; }
  if(errRoster) console.error("Error cargando lightdata_id de choferes_roster:", errRoster);
  lightdataIdPorChofer = {};
  (roster || []).forEach(c => { lightdataIdPorChofer[c.lightdata_id] = c.id; });

  const pasadas = [];
  (envios || []).forEach(e => {
    if(e.did_cliente == null || e.chofer_lightdata_id == null) return;
    const choferId = lightdataIdPorChofer[e.chofer_lightdata_id];
    if(choferId == null) return; // chofer de lightdata sin vincular a choferes_roster -- no se puede atribuir, se ignora.
    // Hora ART = hora UTC del timestamp - 3hs (mismo criterio ART=UTC-3
    // fijo que el resto del proyecto, ver `fechas.js`).
    const d = new Date(e.fecha_colecta);
    const minutosArt = ((d.getUTCHours() * 60 + d.getUTCMinutes()) - 180 + 1440) % 1440;
    pasadas.push({
      did: e.did_cliente, choferId, minutos: minutosArt,
      horaTexto: new Date(d.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(11, 16),
    });
  });
  return pasadas;
}

function marcarColectadoPorLightdata(pasadas){
  filas.forEach(f => { f.colectado = false; f.horaColectadoLightdata = null; });

  // Ventanas horarias por tienda (pedido 2026-12-18): todos los turnos de
  // un mismo `did_cliente` ese día, sin importar el chofer -- 2 choferes
  // con el mismo horario comparten la misma ventana (se separan después
  // por chofer), eso es correcto.
  const horasPorDid = {};
  filas.forEach(f => {
    if(f.did_cliente == null) return;
    const min = minutosDeHora(f.hora_colecta);
    if(min == null) return;
    (horasPorDid[f.did_cliente] = horasPorDid[f.did_cliente] || new Set()).add(min);
  });
  const ventanasPorDid = {};
  Object.entries(horasPorDid).forEach(([did, set]) => {
    const horas = [...set].sort((a, b) => a - b);
    ventanasPorDid[did] = horas.map((inicio, i) => ({ inicio, fin: i + 1 < horas.length ? horas[i + 1] : Infinity }));
  });

  // Agrupar pasadas de lightdata por tienda -- dentro de ese grupo, cada
  // pasada cae en UNA sola ventana (la de su propio horario), así que
  // alcanza con revisar a qué ventana pertenece cada una.
  //
  // Pedido 2026-12-19: se sacó la exigencia de que el chofer de la pasada
  // coincida con el chofer ASIGNADO en la planificación -- con datos
  // reales (18/12) esa exigencia dejaba "Colectado" en 11 de 123 colectas
  // del día, porque en la práctica el chofer que efectivamente retira
  // suele no ser exactamente el planificado (reemplazos de último
  // momento). Validar solo tienda+ventana horaria (sin mirar el chofer)
  // subía esas 11 a 76 de 123 -- decisión explícita del usuario de
  // priorizar reflejar la operación real por sobre la precisión fina del
  // caso "2 choferes en la misma tienda/horario" que motivó la exigencia
  // original.
  const pasadasPorDid = {};
  pasadas.forEach(p => {
    (pasadasPorDid[p.did] = pasadasPorDid[p.did] || []).push(p);
  });

  filas.forEach(f => {
    if(f.did_cliente == null) return;
    const minTurno = minutosDeHora(f.hora_colecta);
    if(minTurno == null) return;
    const ventanas = ventanasPorDid[f.did_cliente] || [];
    const ventana = ventanas.find(v => v.inicio === minTurno) || { inicio: minTurno, fin: Infinity };
    const bolsa = pasadasPorDid[f.did_cliente] || [];
    const candidatas = bolsa
      .filter(p => p.minutos >= ventana.inicio && p.minutos < ventana.fin)
      .sort((a, b) => a.minutos - b.minutos);
    if(candidatas.length){
      f.colectado = true;
      f.horaColectadoLightdata = candidatas[0].horaTexto;
    }
  });
}

function renderMapa(){
  const cont = document.getElementById("mapa-colectas-seguimiento");
  if(!cont || typeof L === "undefined") return; // Leaflet no cargó (CDN caído) -- no romper el resto de la pantalla.

  if(!mapaColectas){
    // Pedido 2026-12-18: el `maxBounds` duro (no se podía panear/alejar
    // fuera de la caja) era para evitar que un pin mal geocodificado
    // corriera la vista -- pero con eso ya resuelto (la caja se ajustó y
    // se valida la provincia al geocodificar, ver más arriba) este
    // candado solo molestaba: el usuario no podía alejarse a mirar otra
    // provincia por ningún motivo (ej. para revisar algo a mano). Queda
    // libre para navegar como cualquier mapa; sigue arrancando centrado
    // en Buenos Aires por defecto.
    mapaColectas = L.map(cont).setView([-34.6037, -58.3816], 10);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19,
    }).addTo(mapaColectas);
  }

  marcadoresColectas.forEach(m => mapaColectas.removeLayer(m));
  marcadoresColectas = [];

  // Agrupar por coordenada (redondeada a ~1m) -- varias colectas de la
  // misma tienda a distintos horarios comparten punto. El pin representa
  // "falta todavía algo de este punto" -- Pendiente y Colectado siguen
  // mostrando pin (con su color), solo Llegó lo saca del mapa (pedido
  // 2026-12-18: antes Colectado también ocultaba el pin -- se revirtió,
  // "colectado" sigue siendo relevante para seguir el punto hasta que
  // efectivamente llegue a depósito).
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

  // Mismo color que el estado de la card (pedido 2026-12-18): el punto es
  // rojo mientras tenga AL MENOS una colecta pendiente (todavía ni
  // siquiera la primera pasada), y pasa a azul recién cuando TODAS las
  // que quedan en ese punto ya están Colectadas (solo falta que lleguen a
  // depósito).
  const COLOR_PENDIENTE = "var(--rojo)", COLOR_COLECTADO = "var(--azul)";

  const puntos = [];
  Object.values(porPunto).forEach(p => {
    const hayPendientes = p.colectas.some(f => !f.colectado);
    const color = hayPendientes ? COLOR_PENDIENTE : COLOR_COLECTADO;
    const cantidad = p.colectas.length;
    // Con 2+ colectas en el mismo punto, el número de pin muestra cuántas
    // quedan por resolver ahí -- baja de a una a medida que se van
    // marcando Llegó (pedido 2026-12-18: antes solo se veía un punto
    // apenas más grande, sin forma de saber cuántas pasadas faltaban).
    const marker = cantidad > 1
      ? L.marker([p.lat, p.lng], {
          icon: L.divIcon({
            className: "pin-colecta-multiple",
            html: `<span style="background:${color};">${cantidad}</span>`,
            iconSize: [24, 24], iconAnchor: [12, 12],
          }),
        }).addTo(mapaColectas)
      : L.circleMarker([p.lat, p.lng], { radius: 9, color: "#fff", weight: 2, fillColor: color, fillOpacity: 1 }).addTo(mapaColectas);
    // Pedido 2026-12-18: el tooltip tenía solo la dirección -- faltaba el
    // nombre de la tienda y quedaba ambiguo con qué turno/repartidor
    // correspondía cada línea si había varios en el mismo punto.
    const primera = p.colectas[0];
    const nombreTiendaPopup = tituloTexto((primera.lightdata_clientes && primera.lightdata_clientes.nombre_fantasia) || "")
      || (primera.did_cliente ? tituloTexto(primera.direccion) : "Particular");
    const items = p.colectas
      .slice()
      .sort((a, b) => (a.hora_colecta || "").localeCompare(b.hora_colecta || ""))
      .map(f => `${f.hora_colecta ? f.hora_colecta.slice(0, 5) : "Sin hora"} — ${f.choferes_roster ? tituloTexto(f.choferes_roster.nombre) : "Sin asignar"} (${f.colectado ? "Colectado" : "Pendiente"})`)
      .join("<br>");
    marker.bindPopup(`<strong>${nombreTiendaPopup}</strong><br>${tituloTexto(primera.direccion)}<br>${items}`);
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
    .select("id,chofer_id,did_cliente,direccion,turno,hora_colecta,llego,hora_llegada,monto,modo_pago,extra,observacion,latitud,longitud,escaneo_en_sitio,choferes_roster(nombre),lightdata_clientes(nombre_fantasia)")
    .eq("fecha", fechaActual)
    .order("hora_colecta");
  if(error){ console.error("Error cargando colectas_diarias:", error); return; }
  filas = data || [];
  const pasadasLightdata = await cargarColectadoLightdata();
  marcarColectadoPorLightdata(pasadasLightdata);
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

// Pedido 2026-12-18: 3 estados, no 2 -- "Colectado" (lightdata ya escaneó
// en la tienda, viene de `fecha_colecta`, ver `marcarColectadoPorLightdata`)
// es un estado intermedio informativo entre Pendiente y Llegó (la acción
// manual del botón). Pendiente=rojo, Colectado=azul, Llegó=verde (franja
// izquierda de la card + badge en la cabecera).
function estadoColecta(f){
  if(f.llego) return { clave: "llego", texto: "Llegó", color: "verde" };
  if(f.colectado) return { clave: "colectado", texto: "Colectado", color: "azul" };
  return { clave: "pendiente", texto: "Pendiente", color: "rojo" };
}

function tarjetaColecta(f){
  const estado = estadoColecta(f);
  const pendiente = !f.llego;
  const direccionTexto = tituloTexto(f.direccion);
  const nombreTienda = tituloTexto((f.lightdata_clientes && f.lightdata_clientes.nombre_fantasia) || "") || (f.did_cliente ? direccionTexto : "Particular");
  const chofer = f.choferes_roster ? tituloTexto(f.choferes_roster.nombre) : "Sin asignar";
  const hora = f.hora_colecta ? f.hora_colecta.slice(0, 5) : "Sin hora";
  const horaLlegada = f.llego && f.hora_llegada ? new Date(f.hora_llegada).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" }) : null;
  return `
    <div class="colecta-item-seguimiento estado-${estado.clave}" data-id="${f.id}">
      <div class="colecta-item-cabecera">
        <strong title="${nombreTienda}">${nombreTienda}</strong>
        <span class="badge-estado-colecta ${estado.clave}">${estado.texto}</span>
        <span class="colecta-item-iconos">
          <button type="button" class="btn-icono-chico btn-llego-colecta ${pendiente ? "pendiente" : "llegada"}" data-id="${f.id}" data-llego="${f.llego}" title="${pendiente ? "Marcar llegó" : "Marcar pendiente"}"><i data-lucide="${pendiente ? "check" : "check-circle-2"}"></i></button>
          <button type="button" class="btn-icono-chico btn-editar-colecta-diaria" data-id="${f.id}" title="Editar"><i data-lucide="pencil"></i></button>
          <button type="button" class="btn-icono-chico btn-eliminar-colecta-diaria" data-id="${f.id}" title="Eliminar"><i data-lucide="trash-2"></i></button>
        </span>
      </div>
      <div class="colecta-item-direccion" title="${direccionTexto}">${direccionTexto}${f.extra ? ' <span class="badge gris">Extra</span>' : ""}${!f.did_cliente ? ' <span class="badge gris">Sin tienda registrada</span>' : ""}</div>
      <div class="colecta-item-datos">
        <span class="dato"><i data-lucide="clock"></i>${horaLlegada ? `Llegó ${horaLlegada}` : (f.colectado && f.horaColectadoLightdata ? `Colectado ${f.horaColectadoLightdata}` : hora)}</span>
        <span class="dato"><i data-lucide="user"></i>${chofer}</span>
        <span class="dato"><i data-lucide="circle-dollar-sign"></i>$ ${Number(f.monto).toLocaleString("es-AR", { minimumFractionDigits: 2 })}</span>
      </div>
      ${f.observacion ? `<div class="colecta-item-observacion"><i data-lucide="message-square"></i>${tituloTexto(f.observacion)}</div>` : ""}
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
  if(filtros.estado) filasFiltradas = filasFiltradas.filter(f => estadoColecta(f).clave === filtros.estado);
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
    .select("id,precio,chofer_id,clientes_colectas_id,clientes_colectas(did_cliente,direccion,turno,dias,hora,activo,escaneo_en_sitio)")
    .eq("activo", true);
  if(error){ console.error("Error cargando colectas_asignacion:", error); await mostrarAviso("No se pudo generar."); return; }

  // Pedido 2026-12-16: el modo de pago es una característica del CHOFER,
  // no tiene nada que ver con el turno de la colecta (el turno es solo una
  // etiqueta horaria -- Mañana/Tarde -- ajena al pago). Vive directo en
  // `choferes_roster.modo_pago_colecta` (pedido 2026-12-30: antes estaba
  // por turno, se simplificó a un solo valor por chofer en el ABM, pestaña
  // Precios) y se usa acá como DEFAULT del día -- editable después para
  // ese día puntual desde "Editar" si ese día lo mandaron a cubrir algo
  // distinto de su rutina habitual (pedido 2026-12-29: la dinámica real
  // del trabajo hace que esto varíe día a día, no es fijo).
  const { data: choferesModo, error: errChoferesModo } = await sb.from("choferes_roster").select("id,modo_pago_colecta");
  if(errChoferesModo) console.error("Error cargando modo_pago_colecta de choferes_roster:", errChoferesModo);
  const modoPagoPorChofer = {};
  (choferesModo || []).forEach(c => { modoPagoPorChofer[c.id] = c.modo_pago_colecta; });

  const candidatas = (asignaciones || []).filter(a => a.clientes_colectas && a.clientes_colectas.activo && diaCorresponde(a.clientes_colectas.dias, fechaDate));

  // Pedido 2026-12-29: ya no se pisa a 0 el monto de las colectas que no
  // son la primera del día -- cada colecta congela su propio precio real
  // (sirve de registro/auditoría en Seguimiento sin importar cómo se le
  // termine pagando), y es el MOTOR DE LIQUIDACIÓN el que decide sumar
  // cada una ("por punto") o cobrar una sola vez el monto fijo del
  // repartidor ("por día"), según `modo_pago` -- ver
  // `calcular_totales_liquidacion_repartidor`.
  candidatas.sort((a, b) => (a.clientes_colectas.hora || "").localeCompare(b.clientes_colectas.hora || ""));
  const payload = candidatas.map(a => ({
    fecha, colectas_asignacion_id: a.id, chofer_id: a.chofer_id, did_cliente: a.clientes_colectas.did_cliente,
    direccion: a.clientes_colectas.direccion, turno: a.clientes_colectas.turno, hora_colecta: a.clientes_colectas.hora,
    monto: a.precio, modo_pago: modoPagoPorChofer[a.chofer_id] || null,
    extra: false, escaneo_en_sitio: a.clientes_colectas.escaneo_en_sitio,
  }));

  if(!payload.length){ await mostrarAviso("No hay colectas planificadas para este día."); return; }

  const { error: errInsert } = await sb.from("colectas_diarias").upsert(payload, { onConflict: "fecha,colectas_asignacion_id", ignoreDuplicates: true });
  if(errInsert){ console.error("Error generando colectas_diarias:", errInsert); await mostrarAviso("No se pudo generar."); return; }

  // Pedido 2026-12-19: el monto/chofer de una fila ya generada sigue
  // congelado (nunca se recalcula al volver a generar -- mismo criterio
  // que una liquidación), pero la DIRECCIÓN sí se sincroniza con lo
  // vigente en Planificación/ABM mientras la colecta no haya llegado
  // todavía -- si no, un cambio de dirección hecho después de generar el
  // día (bug real: "la reja moreno" quedó con la dirección vieja) nunca
  // se reflejaba en Seguimiento hasta el día siguiente.
  const direccionPorAsignacion = {};
  candidatas.forEach(a => { direccionPorAsignacion[a.id] = a.clientes_colectas.direccion; });
  const { data: existentes, error: errExistentes } = await sb.from("colectas_diarias")
    .select("id,colectas_asignacion_id,direccion")
    .eq("fecha", fecha).eq("llego", false).not("colectas_asignacion_id", "is", null);
  if(errExistentes) console.error("Error sincronizando direcciones de colectas_diarias:", errExistentes);
  else {
    const actualizaciones = (existentes || [])
      .filter(e => direccionPorAsignacion[e.colectas_asignacion_id] != null && direccionPorAsignacion[e.colectas_asignacion_id] !== e.direccion)
      .map(e => sb.from("colectas_diarias").update({ direccion: direccionPorAsignacion[e.colectas_asignacion_id] }).eq("id", e.id));
    if(actualizaciones.length) await Promise.all(actualizaciones);
  }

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
    const hora_llegada = llego ? new Date().toISOString() : null;
    const { error } = await sb.from("colectas_diarias").update({ llego, hora_llegada }).eq("id", id);
    if(error){ console.error(error); await mostrarAviso("No se pudo guardar."); return; }
    // Pedido 2026-12-24: cargarDelDia() releía TODA la tabla del día +
    // volvía a cruzar contra `envios` (cargarColectadoLightdata, puede ser
    // cientos de filas) -- con muchas colectas cargadas eso se sentía como
    // varios segundos de demora solo para tildar una. Ya tenemos el
    // resultado de la actualización, así que se corrige la fila en memoria
    // y se re-renderiza directo, sin pedir nada de nuevo a la red.
    const fila = filas.find(f => f.id === id);
    if(fila){ fila.llego = llego; fila.hora_llegada = hora_llegada; }
    render();
    renderMapa();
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
  document.getElementById("colecta-diaria-modo-pago").value = fila.modo_pago || "";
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
  const modoPago = document.getElementById("colecta-diaria-modo-pago").value || null;
  const observacion = document.getElementById("colecta-diaria-observacion").value.trim() || null;
  if(!(monto >= 0)){ await mostrarAviso("El precio no es válido."); return; }

  const fila = filas.find(f => f.id === colectaDiariaEditandoId);
  const btn = document.getElementById("btn-guardar-colecta-diaria-editar");
  btn.disabled = true;
  try {
    const { error } = await sb.from("colectas_diarias")
      .update({ hora_colecta: hora, chofer_id: choferId, monto, modo_pago: modoPago, observacion })
      .eq("id", colectaDiariaEditandoId);
    if(error){ console.error(error); await mostrarAviso("No se pudo guardar."); return; }
    // El modo de pago es una decisión de TODO el día del repartidor, no de
    // esta colecta puntual -- se propaga al resto de sus colectas de ese
    // día para que el motor de liquidación (que agrupa por chofer+fecha)
    // no quede con filas contradictorias el mismo día.
    if(fila){
      const { error: errProp } = await sb.from("colectas_diarias")
        .update({ modo_pago: modoPago })
        .eq("chofer_id", fila.chofer_id).eq("fecha", fechaActual).neq("id", colectaDiariaEditandoId);
      if(errProp) console.error("Error propagando modo de pago al resto del día:", errProp);
    }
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
