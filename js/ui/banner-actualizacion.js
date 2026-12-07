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
let etagInicial = null;
let yaAvisado = false;

async function etagActual() {
  try {
    const resp = await fetch(window.location.pathname, { method: "HEAD", cache: "no-store" });
    return resp.headers.get("etag") || resp.headers.get("last-modified") || null;
  } catch {
    return null; // sin conexión o CORS -- no molestar, se reintenta en el próximo chequeo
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

  document.getElementById("banner-version-nueva-btn").addEventListener("click", () => {
    // URL nueva (con cache-buster) para forzar que index.html mismo se
    // pida de nuevo a la red, no de una copia cacheada por el navegador.
    window.location.href = window.location.pathname + "?_=" + Date.now();
  });
}

async function chequearVersion() {
  const etag = await etagActual();
  if (!etag) return;
  if (etagInicial === null) {
    etagInicial = etag;
    return;
  }
  if (etag !== etagInicial) mostrarBanner();
}

export function iniciarChequeoVersion() {
  chequearVersion();
  setInterval(chequearVersion, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) chequearVersion();
  });
}
