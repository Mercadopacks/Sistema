// Mensajes de "cargando / sin datos / error": un solo formato para todo el sistema.
export const filaEstado = (columnas, texto) => `<tr><td colspan="${columnas}" class="sin-datos">${texto}</td></tr>`;
export const mensajeEstado = (texto) => `<p class="sin-datos">${texto}</p>`;
