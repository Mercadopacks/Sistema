// Pedido 2026-12-18: corregir la ubicación de una colecta directo desde un
// mapa (arrastrando un pin) cuando el geocoding automático (Nominatim) le
// erró a la dirección -- antes la única forma era editar el texto de la
// dirección y esperar que Nominatim acierte la segunda vez. Compartido
// entre Colectas · Planificación (corrige clientes_colectas) y Colectas ·
// Seguimiento (corrige la colecta del día puntual).
let mapaCorreccion = null;
let marcadorCorreccion = null;
let onGuardarActual = null;

const CENTRO_BUENOS_AIRES = [-34.6, -58.45];

// Pedido 2026-12-18: antes la única forma de reubicar un pin era
// arrastrarlo a ciegas sobre un mapa centrado en la ubicación VIEJA (a
// veces muy lejos de la real) -- ahora se puede buscar otra dirección
// (ej. corrigiendo un error de tipeo, o probando sin el piso/depto que
// confunde al geocoder) y centrar el mapa ahí antes de ajustar el pin a
// mano. Mismo motor (Nominatim) y misma caja de Buenos Aires que el resto
// del módulo -- ver el comentario completo en `colectas-planificacion.js`.
const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
// Misma caja ajustada que `colectas-planificacion.js`/`colectas-seguimiento.js`
// (pedido 2026-12-18, ver el comentario completo ahí) -- la caja vieja
// llegaba hasta Gualeguaychú, Entre Ríos.
const BUENOS_AIRES_BBOX = { lat_min: -35.3, lat_max: -34.2, lon_min: -59.3, lon_max: -57.85 };

async function buscarDireccionEnMapa(texto){
  const params = new URLSearchParams({ q: `${texto}, Argentina`, format: "json", limit: "5", countrycodes: "ar" });
  const resp = await fetch(`${NOMINATIM_URL}?${params}`);
  if(!resp.ok) return null;
  const resultados = await resp.json();
  for(const r of resultados){
    const lat = parseFloat(r.lat), lon = parseFloat(r.lon);
    if(lat >= BUENOS_AIRES_BBOX.lat_min && lat <= BUENOS_AIRES_BBOX.lat_max
      && lon >= BUENOS_AIRES_BBOX.lon_min && lon <= BUENOS_AIRES_BBOX.lon_max) return { lat, lon };
  }
  return null;
}

function inicializarMapaSiHaceFalta(){
  if(mapaCorreccion) return;
  mapaCorreccion = L.map("mapa-correccion-ubicacion");
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "© OpenStreetMap",
    maxZoom: 19,
  }).addTo(mapaCorreccion);
  marcadorCorreccion = L.marker(CENTRO_BUENOS_AIRES, { draggable: true }).addTo(mapaCorreccion);
}

export function abrirCorreccionUbicacion({ lat, lng, direccion, onGuardar }){
  document.getElementById("modal-correccion-ubicacion-direccion").textContent = direccion || "";
  document.getElementById("modal-correccion-ubicacion-aviso-busqueda").textContent = "";
  const inputBuscar = document.getElementById("input-buscar-correccion-ubicacion");
  inputBuscar.value = direccion || "";
  document.getElementById("modal-correccion-ubicacion").hidden = false;
  onGuardarActual = onGuardar;

  inicializarMapaSiHaceFalta();
  setTimeout(()=>{
    mapaCorreccion.invalidateSize(); // el <div> puede medir 0 hasta que el modal deja de estar hidden.
    const centro = (lat != null && lng != null) ? [lat, lng] : CENTRO_BUENOS_AIRES;
    mapaCorreccion.setView(centro, lat != null ? 16 : 11);
    marcadorCorreccion.setLatLng(centro);
  }, 0);
}

function cerrarCorreccionUbicacion(){
  document.getElementById("modal-correccion-ubicacion").hidden = true;
  onGuardarActual = null;
}

document.getElementById("btn-buscar-correccion-ubicacion").addEventListener("click", async ()=>{
  const texto = document.getElementById("input-buscar-correccion-ubicacion").value.trim();
  const aviso = document.getElementById("modal-correccion-ubicacion-aviso-busqueda");
  if(!texto) return;
  const btn = document.getElementById("btn-buscar-correccion-ubicacion");
  btn.disabled = true;
  aviso.textContent = "Buscando…";
  aviso.style.color = "";
  try {
    const resultado = await buscarDireccionEnMapa(texto);
    if(!resultado){
      aviso.textContent = "No se encontró esa dirección dentro de Buenos Aires — ajustá el pin a mano.";
      aviso.style.color = "#c0392b";
      return;
    }
    aviso.textContent = "Encontrada — ajustá el pin si hace falta y guardá.";
    aviso.style.color = "#1e7e3c";
    mapaCorreccion.setView([resultado.lat, resultado.lon], 16);
    marcadorCorreccion.setLatLng([resultado.lat, resultado.lon]);
  } catch(e){
    console.error("Error buscando dirección:", e);
    aviso.textContent = "Error buscando la dirección.";
    aviso.style.color = "#c0392b";
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-cancelar-correccion-ubicacion").addEventListener("click", cerrarCorreccionUbicacion);
document.getElementById("modal-correccion-ubicacion").addEventListener("click", (e)=>{
  if(e.target.id === "modal-correccion-ubicacion") cerrarCorreccionUbicacion();
});
document.getElementById("btn-guardar-correccion-ubicacion").addEventListener("click", async ()=>{
  if(!onGuardarActual) return;
  const { lat, lng } = marcadorCorreccion.getLatLng();
  const btn = document.getElementById("btn-guardar-correccion-ubicacion");
  btn.disabled = true;
  try {
    await onGuardarActual(lat, lng);
    cerrarCorreccionUbicacion();
  } finally {
    btn.disabled = false;
  }
});
