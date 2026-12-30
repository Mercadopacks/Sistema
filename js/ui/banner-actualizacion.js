// Aviso de versión nueva disponible (pedido 2026-12-08): el dashboard es
// HTML/JS estático servido por GitHub Pages, sin build step ni hash en
// los nombres de archivo -- cuando se sube un cambio, un usuario que ya
// tenía la pestaña abierta (o cuyo navegador cacheó el JS viejo) sigue
// corriendo código desactualizado sin ningún indicio de que algo esté
// mal (bug real 2026-12-08: un admin vio precios de cliente vacíos por
// esto, y no tenía forma de saber que era un problema de caché).
//
// No hay forma de versionar cada archivo .js sin agregar un build step
// (los `import` de ES modules son rutas estáticas, no se les puede
// agregar un query string dinámico) -- en cambio, se detecta la versión
// nueva consultando el ETag/Last-Modified de `index.html` con `cache:
// "no-store"` (ignora el caché del navegador para ESTA consulta
// puntual, sin importar qué Cache-Control tenga la página), y se avisa
// con un banner no bloqueante -- nunca se recarga solo, para no perder
// un formulario a mitad de llenar.
//
// El ETag solo es la señal barata de "hubo una publicación" (2026-12-30):
// GitHub Pages lo renueva en CADA push a main, aunque solo cambien scripts
// de Python o migraciones, y el banner aparecía sin que hubiera cambiado
// ninguna pantalla. Por eso, cuando el ETag cambia, se compara además el
// contenido real de index.html y de los .js cargados contra el que está
// corriendo esta pestaña, y se avisa solo si difiere.
//
// GitHub Pages permite guardar cada archivo 10 minutos, así que una página
// recién abierta puede correr .js viejos. Al entrar se compara contra lo
// publicado y, si difiere, se recarga sola (todavía no hay nada a medio
// llenar). "no-cache" revalida y deja renovado el caché del navegador, por
// eso alcanza con una recarga común, sin Ctrl+Shift+R.
const CLAVE_RECARGA = "mp-version-recargada";
let etagInicial = null;
let archivos = null;
let huellaInicial = null; // promesa con el hash de lo que corre esta pestaña
let yaAvisado = false;
let usuarioEscribio = false;

async function etagActual() {
  try {
    const resp = await fetch(window.location.pathname, { method: "HEAD", cache: "no-store" });
    return resp.headers.get("etag") || resp.headers.get("last-modified") || null;
  } catch {
    return null; // sin conexión o CORS -- no molestar, se reintenta en el próximo chequeo
  }
}

function archivosDeLaApp() {
  const propios = performance.getEntriesByType("resource")
    .map((r) => new URL(r.name))
    .filter((u) => u.origin === window.location.origin && /\.(js|css)$/.test(u.pathname))
    .map((u) => u.pathname);
  return [window.location.pathname + window.location.search, ...[...new Set(propios)].sort()];
}

async function calcularHuella(cache) {
  try {
    const textos = await Promise.all(archivos.map(async (ruta) => {
      const resp = await fetch(ruta, { cache });
      // Un archivo borrado o renombrado también es una versión nueva.
      if (resp.status === 404) return "404";
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return resp.text();
    }));
    const datos = new TextEncoder().encode(JSON.stringify(textos));
    const hash = await crypto.subtle.digest("SHA-256", datos);
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

function mostrarBanner() {
  if (yaAvisado || document.getElementById("banner-version-nueva")) return;
  yaAvisado = true;

  const banner = document.createElement("div");
  banner.id = "banner-version-nueva";
  banner.style.cssText = `
    position:fixed; left:50%; bottom:24px; transform:translateX(-50%);
    z-index:9999; background:#111; color:#fff; border-radius:12px;
    box-shadow:0 8px 24px rgba(0,0,0,.25); padding:14px 16px 14px 18px;
    display:flex; align-items:center; gap:14px; font-family:Nunito,sans-serif;
    max-width:min(92vw,480px);
  `;
  banner.innerHTML = `
    <i data-lucide="refresh-cw" style="flex:none;width:20px;height:20px;color:#F5B106;"></i>
    <span style="flex:1;font-size:14px;line-height:1.4;">
      Hay una versión nueva del sistema. Actualizá la página para evitar errores con datos viejos.
    </span>
    <button id="banner-version-nueva-btn" style="flex:none;background:#F5B106;color:#111;
      border:none;border-radius:8px;padding:8px 14px;font-weight:700;font-size:13.5px;
      cursor:pointer;font-family:inherit;">Actualizar</button>
  `;
  document.body.appendChild(banner);
  if (typeof lucide !== "undefined") lucide.createIcons();

  document.getElementById("banner-version-nueva-btn").addEventListener("click", async (ev) => {
    ev.currentTarget.disabled = true;
    ev.currentTarget.textContent = "Actualizando…";
    // Renueva los .js guardados antes de recargar; con tope de tiempo para
    // que una conexión lenta no deje el botón trabado.
    await Promise.race([calcularHuella("no-cache"), new Promise((ok) => setTimeout(ok, 8000))]);
    // URL nueva (con cache-buster) para forzar que index.html mismo se
    // pida de nuevo a la red, no de una copia cacheada por el navegador.
    window.location.href = window.location.pathname + "?_=" + Date.now();
  });
}

async function chequearVersion() {
  if (yaAvisado) return;
  const etag = await etagActual();
  if (!etag) return;
  if (etagInicial === null) {
    etagInicial = etag;
    return;
  }
  if (etag === etagInicial) {
    // Falló la lectura inicial y todavía no se publicó nada: se rehace.
    if (!(await huellaInicial)) huellaInicial = calcularHuella("force-cache");
    return;
  }

  const [inicial, publicada] = await Promise.all([huellaInicial, calcularHuella("no-cache")]);
  if (!publicada) return; // falló la descarga: se reintenta en el próximo chequeo
  if (publicada === inicial) {
    etagInicial = etag; // se publicó algo que no toca las pantallas
    return;
  }
  mostrarBanner();
}

async function actualizarAlEntrar() {
  const inicial = await huellaInicial; // antes de revalidar, que pisa el caché
  if (!inicial) return;
  const publicada = await calcularHuella("no-cache");
  if (!publicada || publicada === inicial) return;
  // Ya empezó a escribir (ej. la contraseña): no se le borra, se avisa.
  if (usuarioEscribio) return mostrarBanner();
  // Una sola recarga automática por versión: nunca un bucle.
  try {
    if (sessionStorage.getItem(CLAVE_RECARGA) === publicada) return mostrarBanner();
    sessionStorage.setItem(CLAVE_RECARGA, publicada);
  } catch {
    return mostrarBanner();
  }
  window.location.reload();
}

export function iniciarChequeoVersion() {
  document.addEventListener("input", () => { usuarioEscribio = true; }, { once: true, capture: true });
  archivos = archivosDeLaApp();
  // "force-cache": la copia guardada, que es la que cargó esta pestaña.
  huellaInicial = calcularHuella("force-cache");
  actualizarAlEntrar().then(chequearVersion);
  setInterval(chequearVersion, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) chequearVersion();
  });
}
