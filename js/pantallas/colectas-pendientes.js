// Módulo Colectas (pedido 2026-12-30): "Pendientes de ingreso" — paquetes
// Flex que todavía no entraron, con mapa y ranking de localidades. Sale del
// Excel flex-pendientes-AAAA-MM-DD-HHMM.xlsx; cada archivo es una foto
// completa y se usa siempre el último. Lo que ya existe en `envios` se
// descuenta solo (ver colectas_pendientes_datos en la migración 2027-01-05).
import { sb } from "../core/supabase.js";
import { tituloTexto, formatearFecha, formatearFechaHora } from "../core/formato.js";
import { fechaART } from "../core/fechas.js";
import { crearComboGenerico, crearPopoverGenerico, agregarOpcionesCombo } from "../ui/combos.js";
import { mostrarAviso } from "../ui/dialogos.js";

const VISTA = "vista-colectas-pendientes";
const TAMANOS = [
  { clave: "Grande", plural: "Grandes", variable: "--paquete-grande" },
  { clave: "Chico", plural: "Chicos", variable: "--paquete-chico" },
  { clave: "Sin clasificar", plural: "Sin clasificar", variable: "--paquete-sin-clasificar" },
];
const COLUMNAS = {
  "Entrega": "fecha_entrega", "Tamaño": "tamano", "Envío": "tracking", "Venta": "id_venta", "Cuenta": "cuenta",
  "Dirección": "direccion", "Localidad": "localidad", "Provincia": "provincia", "CP": "cp", "Latitud": "latitud",
  "Longitud": "longitud", "Producto": "producto", "SKU": "sku", "Unidades": "unidades",
};

let datos = null; // { corte, nombre_archivo, envios } del último archivo
let filtros = { busqueda: "", entrega: "", tamano: "", cuenta: "", situacion: "pendiente" };
let modoMapa = "envios";
let zonaAbierta = null;
let mapa = null;
let capa = null;
let zonasVisibles = []; // últimas dibujadas, para reagrupar al cambiar el zoom
let marcadores = new Map(); // tracking -> marcador, para abrirlo desde la lista
let ajustarVista = true;
let cargando = false;
let iniciado = false;

const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const texto = (s) => esc(tituloTexto(s));
const color = (variable) => getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
const colorTamano = (tamano) => color(TAMANOS.find(t => t.clave === tamano).variable);
const claveZona = (e) => `${e.localidad || "Sin localidad"}|${e.provincia || ""}`;
const contar = (lista) => Object.fromEntries(TAMANOS.map(t => [t.clave, lista.filter(e => e.tamano === t.clave).length]));

// ===================== Lectura del Excel =====================

// "mié 30/12" no trae año: se toma el que deja la fecha más cerca del corte
// (un archivo del 30/12 ya incluye entregas del 02/01 del año siguiente).
function fechaConAnio(valor, corte){
  if(valor instanceof Date) return valor.toISOString().slice(0, 10);
  const m = String(valor || "").match(/(\d{1,2})\/(\d{1,2})/);
  if(!m) return null;
  const base = new Date(corte);
  const candidatas = [-1, 0, 1].map(d => new Date(Date.UTC(base.getUTCFullYear() + d, m[2] - 1, m[1])));
  candidatas.sort((a, b) => Math.abs(a - base) - Math.abs(b - base));
  return candidatas[0].toISOString().slice(0, 10);
}

export function leerExcelPendientes(contenido, nombreArchivo){
  const m = nombreArchivo.match(/(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})/);
  if(!m) throw new Error("El nombre del archivo tiene que incluir la fecha y la hora, por ejemplo flex-pendientes-2026-12-30-1200.xlsx.");
  const corte = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00-03:00`;
  if(Number.isNaN(new Date(corte).getTime())) throw new Error("La fecha del nombre del archivo no es válida.");

  let hoja;
  try { hoja = XLSX.read(contenido, { type: "array" }).Sheets["Pedidos"]; }
  catch { throw new Error("No se pudo leer el archivo. Tiene que ser un Excel (.xlsx)."); }
  if(!hoja) throw new Error('El archivo no tiene la hoja "Pedidos".');

  const filas = XLSX.utils.sheet_to_json(hoja, { header: 1, defval: null });
  const encabezado = (filas.shift() || []).map(c => String(c ?? "").trim());
  const faltan = Object.keys(COLUMNAS).filter(c => !encabezado.includes(c));
  if(faltan.length) throw new Error(`Faltan columnas en la hoja "Pedidos": ${faltan.join(", ")}.`);

  const envios = filas.filter(f => f[encabezado.indexOf("Envío")]).map(f => {
    const e = {};
    Object.entries(COLUMNAS).forEach(([titulo, campo]) => { e[campo] = f[encabezado.indexOf(titulo)]; });
    ["tracking", "id_venta", "cp", "sku"].forEach(c => { if(e[c] != null) e[c] = String(e[c]).trim(); });
    ["latitud", "longitud", "unidades"].forEach(c => { e[c] = typeof e[c] === "number" ? e[c] : null; });
    e.fecha_entrega = fechaConAnio(e.fecha_entrega, corte);
    if(!TAMANOS.some(t => t.clave === e.tamano)) e.tamano = "Sin clasificar";
    return e;
  });
  return { corte, envios };
}

async function subirArchivo(archivo){
  const btn = el("btn-cargar-colectas-pendientes");
  btn.disabled = true;
  try {
    const { corte, envios } = leerExcelPendientes(await archivo.arrayBuffer(), archivo.name);
    const { data, error } = await sb.rpc("importar_colectas_pendientes", {
      p_nombre_archivo: archivo.name, p_corte: corte, p_filas: envios,
    });
    if(error){ console.error("Error guardando pendientes de ingreso:", error); throw new Error("No se pudo guardar el archivo. Probá de nuevo."); }
    const masNuevo = datos && new Date(datos.corte) > new Date(corte);
    ajustarVista = true;
    await cargar();
    mostrarAviso(masNuevo
      ? `Se guardaron ${data} envíos, pero la pantalla sigue mostrando el archivo más reciente (${formatearFechaHora(datos.corte)}).`
      : `Se cargaron ${data} envíos.`);
  } catch(e){
    mostrarAviso(e.message);
  } finally {
    btn.disabled = false;
  }
}

// ===================== Filtros =====================

function coincide(e, { ignorarSituacion = false } = {}){
  if(filtros.entrega && e.fecha_entrega !== filtros.entrega) return false;
  if(filtros.tamano && e.tamano !== filtros.tamano) return false;
  if(filtros.cuenta && e.cuenta !== filtros.cuenta) return false;
  if(!ignorarSituacion && filtros.situacion && (filtros.situacion === "ingresado") !== !!e.estado_sistema) return false;
  const q = filtros.busqueda.trim().toLowerCase();
  return !q || [e.tracking, e.id_venta, e.cuenta, e.direccion, e.localidad, e.cp, e.producto, e.sku]
    .some(v => String(v ?? "").toLowerCase().includes(q));
}

function repoblarCombo(id, valorActual, etiquetaTodos, opciones){
  const cont = document.querySelector(`#${id}`);
  const existe = opciones.some(o => o.valor === valorActual);
  cont.querySelector(".combo-filtro-lista").innerHTML = `<li data-valor="" aria-selected="${!existe}">${etiquetaTodos}</li>`;
  agregarOpcionesCombo(id, opciones);
  if(existe) cont.querySelectorAll(".combo-filtro-lista li").forEach(li => li.setAttribute("aria-selected", li.dataset.valor === valorActual));
  else cont.querySelector(".combo-filtro-btn").textContent = etiquetaTodos;
  return existe ? valorActual : "";
}

function repoblarCombos(){
  const unicos = (campo) => [...new Set(datos.envios.map(e => e[campo]).filter(Boolean))].sort();
  const hoy = fechaART(0);
  filtros.entrega = repoblarCombo("combo-entrega-colectas-pendientes", filtros.entrega, "Todas las entregas",
    unicos("fecha_entrega").map(f => ({ valor: f, texto: f === hoy ? `Hoy ${formatearFecha(f)}` : formatearFecha(f) })));
  filtros.cuenta = repoblarCombo("combo-cuenta-colectas-pendientes", filtros.cuenta, "Todas",
    unicos("cuenta").map(c => ({ valor: c, texto: c })));
}

// ===================== Render =====================

function renderKpis(){
  const base = datos.envios.filter(e => coincide(e, { ignorarSituacion: true }));
  const pendientes = base.filter(e => !e.estado_sistema);
  const n = contar(pendientes);
  const tarjeta = (icono, label, valor, punto) => `<div class="kpi-ruta"><div class="label">${punto
    ? `<span class="punto-paquete" style="background:var(${punto});"></span>` : `<i data-lucide="${icono}"></i>`}${label}</div><div class="valor">${valor}</div></div>`;
  el("kpis-colectas-pendientes").innerHTML = tarjeta("package-open", "Pendientes a colectar", pendientes.length)
    + TAMANOS.map(t => tarjeta("", t.plural, n[t.clave], t.variable)).join("")
    + tarjeta("package-check", "Ya ingresados", base.length - pendientes.length);
}

function agruparZonas(lista){
  const zonas = new Map();
  lista.forEach(e => {
    const clave = claveZona(e);
    if(!zonas.has(clave)) zonas.set(clave, { clave, localidad: e.localidad || "Sin localidad", provincia: e.provincia, envios: [] });
    zonas.get(clave).envios.push(e);
  });
  return [...zonas.values()].map(z => ({ ...z, n: contar(z.envios) }))
    .sort((a, b) => b.envios.length - a.envios.length || a.localidad.localeCompare(b.localidad));
}

function renderLista(zonas){
  const cont = el("lista-colectas-pendientes");
  if(!zonas.length){
    cont.innerHTML = `<p class="sin-datos">No hay envíos con los filtros elegidos.</p>`;
    return;
  }
  const maximo = zonas[0].envios.length;
  cont.innerHTML = zonas.map(z => {
    const abierta = z.clave === zonaAbierta;
    const detalle = TAMANOS.filter(t => z.n[t.clave]).map(t => `${z.n[t.clave]} ${t.plural.toLowerCase()}`).join(" · ");
    return `<div class="zona-pendientes${abierta ? " abierta" : ""}">
      <button type="button" class="zona-pendientes-cabecera" data-zona="${esc(z.clave)}" aria-expanded="${abierta}" title="${texto(z.localidad)} — ${detalle}">
        <span class="zona-pendientes-nombre">${texto(z.localidad)}</span>
        <span class="zona-pendientes-barra"><span style="width:${100 * z.envios.length / maximo}%;">${TAMANOS.filter(t => z.n[t.clave])
          .map(t => `<i style="flex:${z.n[t.clave]}; background:var(${t.variable});"></i>`).join("")}</span></span>
        <strong>${z.envios.length}</strong>
        <i data-lucide="chevron-down" class="chevron"></i>
      </button>
      ${abierta ? z.envios.map(e => `<button type="button" class="envio-pendiente" data-tracking="${esc(e.tracking)}" title="${texto(e.direccion)} — ${texto(e.producto)}">
        <span class="punto-paquete" style="background:var(${TAMANOS.find(t => t.clave === e.tamano).variable});"></span>
        <span class="envio-pendiente-texto"><strong>${texto(e.direccion)}</strong><span>${esc(e.cuenta)} · ${texto(e.producto)}</span></span>
        ${e.estado_sistema ? `<span class="badge verde">Ingresado</span>` : ""}
      </button>`).join("") : ""}
    </div>`;
  }).join("");
}

// Pin redondo con la cantidad y un anillo repartido entre grandes y chicos.
function pinCantidad(lista, lado){
  const n = contar(lista);
  let desde = 0;
  const tramos = TAMANOS.filter(t => n[t.clave]).map(t => {
    const hasta = desde + 100 * n[t.clave] / lista.length;
    const tramo = `${colorTamano(t.clave)} ${desde}% ${hasta}%`;
    desde = hasta;
    return tramo;
  });
  return L.divIcon({
    className: "pin-pendientes",
    html: `<span style="background:conic-gradient(${tramos.join(",")});"><b>${lista.length}</b></span>`,
    iconSize: [lado, lado], iconAnchor: [lado / 2, lado / 2],
  });
}

// Junta los envíos que se verían a menos de 60 px entre sí con el zoom
// actual: al acercar el mapa, cada grupo se separa en otros más chicos.
function agruparPorCercania(lista){
  const grupos = [];
  lista.forEach(e => {
    const p = mapa.project([e.latitud, e.longitud]);
    let cercano = null, distancia = 60;
    grupos.forEach(g => { const d = g.px.distanceTo(p); if(d < distancia){ cercano = g; distancia = d; } });
    if(!cercano){ grupos.push({ px: p, envios: [e] }); return; }
    const n = cercano.envios.push(e);
    cercano.px = L.point(cercano.px.x + (p.x - cercano.px.x) / n, cercano.px.y + (p.y - cercano.px.y) / n);
  });
  return grupos.map(g => ({ envios: g.envios, centro: mapa.unproject(g.px) }));
}

function popupEnvio(e){
  return `<strong>${texto(e.direccion)}</strong><br>${texto(e.localidad)}${e.cp ? ` (CP ${esc(e.cp)})` : ""}
    <br>${esc(e.tamano)} · ${texto(e.producto)}${e.unidades > 1 ? ` × ${e.unidades}` : ""}
    <br>${esc(e.cuenta)} · Envío ${esc(e.tracking)}<br>Entrega ${formatearFecha(e.fecha_entrega)}
    ${e.estado_sistema ? `<br><strong>Ya ingresó:</strong> ${esc(e.estado_sistema)}` : ""}`;
}

function renderMapa(zonas){
  zonasVisibles = zonas;
  const cont = el("mapa-colectas-pendientes");
  if(typeof L === "undefined"){ cont.innerHTML = `<p class="sin-datos">No se pudo cargar el mapa. Actualizá la página.</p>`; return; }
  if(!mapa){
    mapa = L.map(cont).setView([-34.6037, -58.3816], 10);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "&copy; OpenStreetMap", maxZoom: 19 }).addTo(mapa);
    capa = L.layerGroup().addTo(mapa);
    mapa.on("zoomend", () => { if(modoMapa === "zonas") renderMapa(zonasVisibles); });
  }
  capa.clearLayers();
  marcadores = new Map();

  const conUbicacion = (lista) => lista.filter(e => e.latitud != null && e.longitud != null);
  const visibles = zonas.filter(z => !zonaAbierta || z.clave === zonaAbierta);
  const puntos = conUbicacion(visibles.flatMap(z => z.envios)).map(e => [e.latitud, e.longitud]);

  if(modoMapa === "zonas"){
    const grupos = agruparPorCercania(conUbicacion(visibles.flatMap(z => z.envios)));
    const maximo = Math.max(1, ...grupos.map(g => g.envios.length));
    grupos.forEach(g => {
      const lado = Math.round(28 + 28 * Math.sqrt(g.envios.length / maximo));
      const n = contar(g.envios);
      const localidades = agruparZonas(g.envios).map(z => `${texto(z.localidad)}: ${z.envios.length}`);
      const resto = localidades.length - 8;
      L.marker(g.centro, { icon: pinCantidad(g.envios, lado) }).addTo(capa)
        .bindPopup(`<strong>${g.envios.length} ${g.envios.length === 1 ? "envío" : "envíos"} en esta zona</strong>
          <br>${TAMANOS.filter(t => n[t.clave]).map(t => `${t.plural}: ${n[t.clave]}`).join(" · ")}
          <br>${localidades.slice(0, 8).join("<br>")}${resto > 0 ? `<br>y ${resto} localidades más` : ""}`);
    });
  } else {
    const porPunto = new Map();
    conUbicacion(visibles.flatMap(z => z.envios)).forEach(e => {
      const clave = `${e.latitud.toFixed(5)}|${e.longitud.toFixed(5)}`;
      if(!porPunto.has(clave)) porPunto.set(clave, []);
      porPunto.get(clave).push(e);
    });
    // Los grandes se dibujan al final para quedar por encima de los chicos.
    [...porPunto.values()].sort((a, b) => a.some(e => e.tamano === "Grande") - b.some(e => e.tamano === "Grande")).forEach(lista => {
      const punto = [lista[0].latitud, lista[0].longitud];
      const marcador = lista.length > 1
        ? L.marker(punto, { icon: pinCantidad(lista, 28) })
        : L.circleMarker(punto, { radius: lista[0].tamano === "Grande" ? 10 : 7, color: "#fff", weight: 2, fillColor: colorTamano(lista[0].tamano), fillOpacity: 1 });
      marcador.addTo(capa).bindPopup(lista.map(popupEnvio).join("<hr>"));
      lista.forEach(e => marcadores.set(e.tracking, marcador));
    });
  }

  const sinUbicar = visibles.flatMap(z => z.envios).length - conUbicacion(visibles.flatMap(z => z.envios)).length;
  el("sin-ubicar-colectas-pendientes").textContent = sinUbicar ? `${sinUbicar} sin ubicación` : "";
  setTimeout(() => {
    mapa.invalidateSize(); // el <div> puede medir 0 hasta que la vista se muestra
    if(ajustarVista && puntos.length){
      mapa.fitBounds(puntos, { padding: [30, 30], maxZoom: 14 });
      ajustarVista = false;
    }
  }, 0);
}

function render(){
  if(!datos) return;
  const zonas = agruparZonas(datos.envios.filter(e => coincide(e)));
  if(zonaAbierta && !zonas.some(z => z.clave === zonaAbierta)) zonaAbierta = null;
  renderKpis();
  renderLista(zonas);
  renderMapa(zonas);
  lucide.createIcons();
}

function mostrarMensaje(html){
  el("kpis-colectas-pendientes").innerHTML = "";
  el("grilla-colectas-pendientes").hidden = true;
  const m = el("mensaje-colectas-pendientes");
  m.hidden = false;
  m.innerHTML = html;
}

async function cargar(){
  if(cargando) return;
  cargando = true;
  if(!datos) mostrarMensaje(`<p class="sin-datos">Cargando…</p>`);
  const { data, error } = await sb.rpc("colectas_pendientes_datos");
  cargando = false;
  if(error){
    console.error("Error cargando pendientes de ingreso:", error);
    datos = null;
    el("corte-colectas-pendientes").textContent = "";
    mostrarMensaje(`<p class="sin-datos">No se pudieron cargar los pendientes.</p><button type="button" class="btn-filtrar" id="btn-reintentar-colectas-pendientes">Reintentar</button>`);
    el("btn-reintentar-colectas-pendientes").addEventListener("click", cargar);
    return;
  }
  datos = data;
  const corte = el("corte-colectas-pendientes");
  if(!datos){
    corte.textContent = "";
    mostrarMensaje(`<p class="sin-datos">Todavía no se cargó ningún archivo de pendientes. Usá el botón de subir para cargar el Excel.</p>`);
    return;
  }
  // Un archivo de otro día se marca: los totales ya no reflejan lo de hoy.
  const esDeHoy = new Date(datos.corte).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }) === fechaART(0);
  corte.className = `badge ${esDeHoy ? "gris" : "amarillo"}`;
  corte.textContent = `Archivo del ${formatearFechaHora(datos.corte)}`;
  corte.title = datos.nombre_archivo;
  el("mensaje-colectas-pendientes").hidden = true;
  el("grilla-colectas-pendientes").hidden = false;
  repoblarCombos();
  render();
}

function inicializar(){
  if(iniciado) return;
  iniciado = true;
  const filtrar = (campo) => (valor) => { filtros[campo] = valor; zonaAbierta = null; ajustarVista = true; render(); };
  crearPopoverGenerico("popover-filtros-colectas-pendientes");
  crearComboGenerico("combo-entrega-colectas-pendientes", filtrar("entrega"));
  crearComboGenerico("combo-tamano-colectas-pendientes", filtrar("tamano"));
  crearComboGenerico("combo-cuenta-colectas-pendientes", filtrar("cuenta"));
  crearComboGenerico("combo-situacion-colectas-pendientes", filtrar("situacion"));
  el("buscar-colectas-pendientes").addEventListener("input", (e) => filtrar("busqueda")(e.target.value));
  el("btn-actualizar-colectas-pendientes").addEventListener("click", cargar);

  const input = el("archivo-colectas-pendientes");
  el("btn-cargar-colectas-pendientes").addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const archivo = input.files[0];
    input.value = ""; // permite volver a elegir el mismo archivo
    if(archivo) await subirArchivo(archivo);
  });

  document.querySelectorAll(`#${VISTA} [data-modo-mapa]`).forEach(chip => chip.addEventListener("click", () => {
    modoMapa = chip.dataset.modoMapa;
    document.querySelectorAll(`#${VISTA} [data-modo-mapa]`).forEach(c => c.classList.toggle("activo", c === chip));
    render();
  }));

  el("lista-colectas-pendientes").addEventListener("click", (ev) => {
    const cabecera = ev.target.closest("[data-zona]");
    if(cabecera){
      zonaAbierta = zonaAbierta === cabecera.dataset.zona ? null : cabecera.dataset.zona;
      ajustarVista = true;
      render();
      return;
    }
    const fila = ev.target.closest("[data-tracking]");
    if(!fila || !mapa) return;
    if(modoMapa === "zonas") document.querySelector(`#${VISTA} [data-modo-mapa="envios"]`).click();
    const marcador = marcadores.get(fila.dataset.tracking);
    if(marcador) { mapa.setView(marcador.getLatLng(), Math.max(mapa.getZoom(), 14)); marcador.openPopup(); }
  });
}

export async function cargarColectasPendientes(){
  inicializar();
  await cargar();
}
