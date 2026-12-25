// Pedido 2026-12-18: motor de geocoding (Nominatim) compartido -- antes vivía
// duplicado parcialmente en clientes.js y mapa-correccion.js. Se extrae acá
// para que Colectas (dirección libre, vía mapa-correccion.js) y Sucursales de
// Clientes (Calle + Altura + Localidad por separado, más preciso) usen el
// mismo motor sin repetir la lógica de limpieza/validación.
const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";

// Caja de Buenos Aires (ver comentario completo en colectas-planificacion.js
// sobre por qué se ajustó -- la caja vieja llegaba hasta Gualeguaychú, Entre Ríos).
export const BUENOS_AIRES_BBOX = { lat_min: -35.3, lat_max: -34.2, lon_min: -59.3, lon_max: -57.85 };

function provinciaValida(address){
  if(!address) return true;
  const prov = address.state || "";
  return !prov || prov === "Buenos Aires" || prov === "Ciudad Autónoma de Buenos Aires";
}

// Pedido 2026-12-19: cuando Nominatim no tiene el número de puerta
// catastrado (frecuente en GBA, ej. Villa Ballester) contesta igual, pero
// con la coincidencia de texto más parecida -- una escuela, un club, un
// comercio con ese nombre en la calle -- en vez de "no encontrado". Esa
// coincidencia cae perfecto dentro de la caja de Buenos Aires (por eso el
// filtro de arriba no la frena) pero es un lugar totalmente distinto (bug
// real: "Belgrano 4961" y "Almirante Brown 3554" en Villa Ballester
// devolvían escuelas en otro barrio). La separamos por su `class`/`type` de
// Nominatim (amenity/shop/tourism/leisure = un lugar con nombre, no una
// dirección) de un resultado que sí es una dirección real.
const CLASES_NO_DIRECCION = new Set(["amenity", "shop", "tourism", "leisure", "office", "craft"]);
function pareceDireccion(r){
  return !CLASES_NO_DIRECCION.has(r.class);
}
// Extrae el último número de la consulta (altura de la calle), para poder
// exigir que el resultado la tenga EXACTA -- mejor devolver "no encontrado"
// (el usuario ajusta el pin a mano) que un lugar con nombre parecido en
// una altura totalmente distinta.
export function extraerAltura(texto){
  const m = (texto || "").match(/(\d+)(?!.*\d)/);
  return m ? m[1] : null;
}

// Limpia piso/depto/oficina/UF/timbre/portero y paréntesis antes de mandarle
// la consulta a Nominatim -- no toca lo que el usuario ve/tipeó.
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
export function limpiarDireccionGeocoding(direccion){
  let limpia = direccion || "";
  RUIDO_GEOCODING.forEach(re => { limpia = limpia.replace(re, " "); });
  return limpia.replace(/[,\s]+/g, " ").replace(/^[\s,-]+|[\s,-]+$/g, "").trim() || direccion;
}

// Consulta ya armada (ej. "Av. Rivadavia 1234, Morón") -- devuelve el
// resultado dentro de la caja de Buenos Aires que mejor matchea, o null si
// ninguno es confiable. `altura` (opcional, la numeración de la calle) se
// exige EXACTA cuando se la pasa -- ver comentario de pareceDireccion/
// CLASES_NO_DIRECCION arriba sobre por qué no alcanza con el bbox.
export async function geocodificarEnArgentina(consulta, altura){
  const params = new URLSearchParams({ q: `${consulta}, Argentina`, format: "json", limit: "5", countrycodes: "ar", addressdetails: "1" });
  const resp = await fetch(`${NOMINATIM_URL}?${params}`);
  if(!resp.ok) return null;
  const resultados = await resp.json();
  const candidatos = resultados.filter(r=>{
    const lat = parseFloat(r.lat), lon = parseFloat(r.lon);
    return lat >= BUENOS_AIRES_BBOX.lat_min && lat <= BUENOS_AIRES_BBOX.lat_max
      && lon >= BUENOS_AIRES_BBOX.lon_min && lon <= BUENOS_AIRES_BBOX.lon_max
      && provinciaValida(r.address);
  });
  if(altura){
    const exacto = candidatos.find(r => String(r.address?.house_number || "").trim() === String(altura).trim());
    return exacto ? { lat: parseFloat(exacto.lat), lon: parseFloat(exacto.lon) } : null;
  }
  const mejor = candidatos.find(pareceDireccion) || null;
  return mejor ? { lat: parseFloat(mejor.lat), lon: parseFloat(mejor.lon) } : null;
}
