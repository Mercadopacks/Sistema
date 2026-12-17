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
