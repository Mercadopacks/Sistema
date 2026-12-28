// Vista compartida de Liquidación (tarjetas de resumen + detalle paginado
// + PDF), usada tanto por Liquidación Clientes (admin, con acciones de
// guardar/confirmar) como por Mis Liquidaciones (cliente, 100% lectura).
// Pedido 2026-11-25 (rediseño, 3ra vuelta): sigue al pie de la letra una
// referencia visual que pasó el usuario — 2 tarjetas separadas (encabezado
// + resumen por zonas, y Detalle de envíos aparte), chips de servicio/tipo
// de liquidación, bullet + chip de cantidad en cada tarjeta de zona, aviso
// dinámico de ítems con tarifa $0,00, filtro de Fecha como combo propio
// (NUNCA <select> nativo, regla del proyecto) con las fechas reales del
// período, columna "ID Venta" en el detalle, y zona como badge. Se saca
// el botón de "Vista previa PDF" (pedido explícito, solo queda Descargar).
import { sb } from "../core/supabase.js";
import { formatearFecha, formatearMoneda, tituloTexto } from "../core/formato.js";
import { crearComboGenerico, agregarOpcionesCombo, crearPopoverGenerico } from "./combos.js";

// ===================== Tarjetas de resumen (zonas + extras) =====================

// Agrupa filas consecutivas del mismo "grupo" (cordón, o "Extras") — las
// filas ya vienen ordenadas por grupo desde el RPC resumen_matriz_
// liquidacion_cliente.
export function agruparFilasResumen(filas){
  const grupos = [];
  (filas || []).forEach(f => {
    const ultimo = grupos[grupos.length - 1];
    if(ultimo && ultimo.grupo === f.grupo) ultimo.filas.push(f);
    else grupos.push({ grupo: f.grupo, filas: [f] });
  });
  return grupos;
}

// Cuánto quedó con tarifa $0,00 (paquetes y colectas) — aviso dinámico
// arriba de las tarjetas, igual a la referencia ("16 paquetes... figuran
// con tarifa $0,00") pero sin el desglose Mediano/Grande de esa
// referencia: acá solo existen 2 categorías (Pequeños/Grandes).
function calcularAvisoTarifaCero(filasResumen){
  let paquetes = 0, colectas = 0;
  agruparFilasResumen(filasResumen || []).forEach(g => {
    g.filas.forEach(f => {
      const cant = Number(f.cantidad) || 0;
      const sinPrecio = f.precio == null || Number(f.precio) === 0;
      if(g.grupo === "Extras"){
        if(f.item === "Colectas" && sinPrecio) colectas += cant;
      } else if(sinPrecio && cant > 0){
        paquetes += cant;
      }
    });
  });
  return { paquetes, colectas };
}

function tarjetaZona(grupo, filas){
  const total = filas.reduce((acc, f) => acc + (Number(f.cantidad) || 0), 0);
  const subtotal = filas.reduce((acc, f) => acc + (Number(f.monto) || 0), 0);
  return `
    <article class="tarjeta-resumen-liquidacion">
      <div class="tarjeta-resumen-header">
        <span class="tarjeta-resumen-titulo"><span class="tarjeta-resumen-bullet"></span>Envíos ${grupo}</span>
        <span class="tarjeta-resumen-total-chico">${total} paq.</span>
      </div>
      <table class="tabla-tarjeta-resumen">
        <thead><tr><th>Tamaño</th><th class="col-num">Cant.</th><th class="col-num">Precio</th><th class="col-num">Total</th></tr></thead>
        <tbody>
          ${filas.map(f => `
            <tr class="${(Number(f.cantidad) || 0) === 0 ? "fila-sin-movimiento" : ""}">
              <td>${f.item}</td>
              <td class="col-num">${f.cantidad == null ? "-" : f.cantidad}</td>
              <td class="col-num">${f.precio == null ? "-" : formatearMoneda(f.precio)}</td>
              <td class="col-num">${formatearMoneda(f.monto)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
      <div class="tarjeta-resumen-pie">
        <span class="tarjeta-resumen-pie-izq">Subtotal <span class="tarjeta-resumen-pie-chip">${total}</span></span>
        <span>${formatearMoneda(subtotal)}</span>
      </div>
    </article>
  `;
}

// Tarjeta de Extras: Concepto | Cant. | Importe (Turbos/Colectas/
// Adicionales/Descuentos).
function tarjetaExtras(filas){
  const subtotal = filas.reduce((acc, f) => acc + (Number(f.monto) || 0), 0);
  return `
    <article class="tarjeta-resumen-liquidacion tarjeta-resumen-liquidacion-extras">
      <div class="tarjeta-resumen-header">
        <span class="tarjeta-resumen-titulo"><span class="tarjeta-resumen-bullet tarjeta-resumen-bullet-negro"></span>Extras</span>
        <span class="tarjeta-resumen-total-chico">Servicios</span>
      </div>
      <table class="tabla-tarjeta-resumen tabla-tarjeta-resumen-extras">
        <thead><tr><th>Concepto</th><th class="col-num">Cant.</th><th class="col-num">Importe</th></tr></thead>
        <tbody>
          ${filas.map(f => `
            <tr>
              <td>${f.item}</td>
              <td class="col-num">${f.cantidad == null ? "-" : f.cantidad}</td>
              <td class="col-num${(Number(f.monto) || 0) < 0 ? " monto-negativo" : ""}">${formatearMoneda(f.monto)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
      <div class="tarjeta-resumen-pie">
        <span>Subtotal Extras</span>
        <span>${formatearMoneda(subtotal)}</span>
      </div>
    </article>
  `;
}

// Pinta la fila de tarjetas (zonas dinámicas en una grilla de 2 columnas +
// Extras aparte a la derecha, ocupando todo el alto — pedido 2026-11-25,
// 4ta vuelta) + el aviso de tarifa $0,00 en el contenedor
// `${prefijo}-tarjetas`/`${prefijo}-aviso-cero`.
export function renderResumenLiquidacion(prefijo, filasResumen){
  const grupos = agruparFilasResumen(filasResumen || []);
  const contTarjetas = document.getElementById(`${prefijo}-tarjetas`);
  if(contTarjetas){
    contTarjetas.innerHTML = grupos.map(g => g.grupo === "Extras" ? tarjetaExtras(g.filas) : tarjetaZona(g.grupo, g.filas)).join("");
  }
  const aviso = document.getElementById(`${prefijo}-aviso-cero`);
  if(aviso){
    const { paquetes, colectas } = calcularAvisoTarifaCero(filasResumen);
    if(paquetes > 0 || colectas > 0){
      const partes = [];
      if(paquetes > 0) partes.push(`${paquetes} paquete${paquetes === 1 ? "" : "s"}`);
      if(colectas > 0) partes.push(`${colectas} colecta${colectas === 1 ? "" : "s"}`);
      aviso.querySelector(".tarjeta-resumen-aviso-texto").textContent = `${partes.join(" y ")} figuran con tarifa $0,00`;
      aviso.hidden = false;
    } else {
      aviso.hidden = true;
    }
  }
}

// ===================== Detalle: buscador + filtros + paginación (client-side) =====================

const COLUMNAS_DETALLE = ["N°", "Fecha", "Tipo", "Cuenta", "ID Venta", "Dirección", "Localidad", "Zona", "Tamaño", "Detalle", "Importe"];

// Pedido 2026-12-14: el filtro "Tipo" pasa a ser el CONCEPTO general
// (Envío/Turbo/Adicional/Descuento, que ya trae así detalle_liquidacion_
// cliente() desde la migración 2026-12-14) -- el nombre puntual del
// extra (ej. "Fletes", "Descuento por paquete perdido o extraviado") se
// mostró antes ACÁ, mezclado con la categoría, y ahora se muestra aparte
// en la columna "Detalle" de la grilla (ver renderDetalle). Solo cambia
// la ETIQUETA mostrada en el combo -- el valor que se compara para
// filtrar sigue siendo el singular que ya trae la base, igual criterio
// que "Envío"/"Turbo".
const ETIQUETA_TIPO_DETALLE = { "Envío": "Envíos", "Turbo": "Turbos", "Adicional": "Adicionales", "Descuento": "Descuentos" };
const BADGES_ZONA = ["negro", "dorado", "gris", "azul", "verde"];

export function crearEstadoDetalle(){
  return {
    filas: [], filtradas: [], pagina: 0, tamanoPagina: 25,
    busqueda: "", fecha: "", zona: "", tamano: "", tipo: "",
    // Pedido 2026-11-27: corrección manual de Cordón/Tamaño por envío,
    // desde Liquidación Clientes (Mis Liquidaciones no setea `onEditar`,
    // así que para esa pantalla esto queda inerte). `conEdicion` decide si
    // existe la columna "Opciones" (se fija una sola vez al montar la
    // vista, ver montarVistaLiquidacion); `soloLectura` decide si el ícono
    // de cada fila está habilitado (una liquidación ya "generada" no se
    // toca — se actualiza en cada apertura de período, ver
    // abrirPantallaLiquidacionCliente en liquidacion-clientes.js).
    conEdicion: false, soloLectura: false, onEditar: null,
  };
}

function aplicarFiltros(estado){
  const b = (estado.busqueda || "").toLowerCase();
  estado.filtradas = estado.filas.filter(f => {
    if(b){
      const texto = `${f.direccion || ""} ${f.localidad || ""} ${f.cuenta || ""} ${f.id_venta || ""}`.toLowerCase();
      if(!texto.includes(b)) return false;
    }
    if(estado.fecha && f.fecha !== estado.fecha) return false;
    if(estado.zona && f.zona !== estado.zona) return false;
    if(estado.tamano && f.tamano !== estado.tamano) return false;
    if(estado.tipo && f.tipo !== estado.tipo) return false;
    return true;
  });
  estado.pagina = 0;
}

// El combo de Tipo también depende de los datos (qué tipos de fila
// aparecen realmente en este período: Envío/Turbo y los tipos de extra
// configurados) — mismo patrón que el combo de Fecha.
function repoblarComboTipo(prefijo, estado){
  const cont = document.getElementById(`${prefijo}-combo-tipo`);
  const tipos = [...new Set(estado.filas.map(f => f.tipo).filter(Boolean))];
  cont.outerHTML = `
    <div class="combo-filtro" id="${prefijo}-combo-tipo">
      <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Tipo: Todos</button>
      <ul class="combo-filtro-lista" role="listbox" hidden>
        <li data-valor="" aria-selected="true">Todos</li>
        ${tipos.map(t => `<li data-valor="${t}">${ETIQUETA_TIPO_DETALLE[t] || t}</li>`).join("")}
      </ul>
    </div>
  `;
  crearComboGenerico(`${prefijo}-combo-tipo`, (valor)=>{ estado.tipo = valor; aplicarFiltros(estado); renderDetalle(prefijo, estado); });
}

// Devuelve un color consistente (no aleatorio) para el badge de Zona,
// según el orden en que aparece esa zona por primera vez en las filas.
export function colorZona(zona, ordenZonas){
  const i = ordenZonas.indexOf(zona);
  return BADGES_ZONA[i >= 0 ? i % BADGES_ZONA.length : 0];
}

function renderDetalle(prefijo, estado){
  const tbody = document.getElementById(`${prefijo}-tabla-detalle`);
  const total = estado.filtradas.length;
  const tam = estado.tamanoPagina;
  const totalPaginas = Math.max(1, Math.ceil(total / tam));
  estado.pagina = Math.min(estado.pagina, totalPaginas - 1);
  const desde = estado.pagina * tam;
  const pagina = estado.filtradas.slice(desde, desde + tam);
  // Pedido 2026-12-29: el color de cada zona tiene que ser SIEMPRE el
  // mismo (CABA siempre el mismo color, en Clientes y en Repartidores) --
  // antes se recalculaba acá mismo según el orden de PRIMERA APARICIÓN en
  // `estado.filas`, que cambia de un período/cliente/repartidor a otro (y
  // nunca coincide entre dos pantallas distintas). Ahora usa el orden
  // canónico del catálogo de Cordones (`estado.ordenZonas`, fijado una
  // sola vez en vincularDetalle con el mismo catálogo que ya se usaba para
  // el combo de filtro) -- estable sea cual sea la data.
  const ordenZonas = estado.ordenZonas || [];
  // Pedido 2026-12-07: una liquidación ya GENERADA es de solo lectura y no
  // tiene nada para hacer en esa columna (ni un botón deshabilitado) -- la
  // columna "Opciones" entera (encabezado incluido) se oculta, no solo el
  // botón.
  const conColumnaOpciones = estado.conEdicion && !estado.soloLectura;
  const thOpciones = document.getElementById(`${prefijo}-th-opciones`);
  if(thOpciones) thOpciones.hidden = !conColumnaOpciones;
  const colspan = 11 + (conColumnaOpciones ? 1 : 0);
  // Solo Envío/Turbo tienen un envío real detrás para corregir -- las
  // filas de Extras (Adicionales/Descuentos/Colectas) no.
  const puedeEditarFila = f => conColumnaOpciones && (f.tipo === "Envío" || f.tipo === "Turbo");
  tbody.innerHTML = !pagina.length
    ? `<tr><td colspan="${colspan}" class="sin-datos">${total ? "Sin resultados para el filtro." : "Sin envíos ni extras en este período."}</td></tr>`
    : pagina.map((f, i) => `
        <tr>
          <td>${desde + i + 1}</td>
          <td>${formatearFecha(f.fecha)}</td>
          <td>${f.tipo}</td>
          <td>${f.cuenta || "—"}</td>
          <td>${f.id_venta || "—"}</td>
          <td>${tituloTexto(f.direccion) || "—"}</td>
          <td>${tituloTexto(f.localidad) || "—"}</td>
          <td>${f.zona ? `<span class="badge-zona-detalle ${colorZona(f.zona, ordenZonas)}">${f.zona}</span>` : "—"}</td>
          <td>${f.tamano || "—"}</td>
          <td>${f.detalle || "—"}</td>
          <td class="col-num">${formatearMoneda(f.monto)}</td>
          ${conColumnaOpciones ? `<td class="col-num">${puedeEditarFila(f) ? `
            <button type="button" class="btn-icono-chico editar" data-id-interno="${f.id_interno || ""}" title="Corregir cordón/tamaño"><i data-lucide="pencil"></i></button>
          ` : ""}</td>` : ""}
        </tr>
      `).join("");
  if(estado.conEdicion && typeof lucide !== "undefined") lucide.createIcons();
  const desdeFila = total ? desde + 1 : 0;
  const hastaFila = Math.min(total, desde + tam);
  document.getElementById(`${prefijo}-detalle-resumen`).textContent =
    total ? `Mostrando ${desdeFila}–${hastaFila} de ${total} registros` : "Sin registros para este filtro.";
  document.getElementById(`${prefijo}-btn-detalle-anterior`).disabled = estado.pagina <= 0;
  document.getElementById(`${prefijo}-btn-detalle-siguiente`).disabled = estado.pagina >= totalPaginas - 1;

  // Bug real 2026-11-25 (5ta vuelta): el chip de cantidad contaba TODAS
  // las filas del detalle (envíos + turbos + colectas + adicionales +
  // descuentos) y se mostraba como "N envíos" — llevaba a comparar ese
  // número contra "Total envíos" del encabezado (que sí excluye extras) y
  // parecer una inconsistencia. Se saca el chip por completo; el único
  // número que queda acá es el subtotal filtrado, sin ambigüedad.
  const subtotalFiltrado = estado.filtradas.reduce((acc, f) => acc + (Number(f.monto) || 0), 0);
  const elSubtotal = document.getElementById(`${prefijo}-detalle-subtotal-filtrado`);
  if(elSubtotal) elSubtotal.textContent = formatearMoneda(subtotalFiltrado);
}

// El combo de Fecha depende de los datos (las fechas reales del período
// cargado) — a diferencia de Zona/Tamaño, no se puede armar una sola vez
// al montar la vista. Se reconstruye entero (mismo patrón que el combo de
// período de Liquidación Clientes) cada vez que cambian las filas.
function repoblarComboFecha(prefijo, estado){
  const cont = document.getElementById(`${prefijo}-combo-fecha`);
  const fechas = [...new Set(estado.filas.map(f => f.fecha).filter(Boolean))].sort();
  cont.outerHTML = `
    <div class="combo-filtro" id="${prefijo}-combo-fecha">
      <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Fecha: Todas</button>
      <ul class="combo-filtro-lista" role="listbox" hidden>
        <li data-valor="" aria-selected="true">Todas</li>
        ${fechas.map(f => `<li data-valor="${f}">${formatearFecha(f)}</li>`).join("")}
      </ul>
    </div>
  `;
  crearComboGenerico(`${prefijo}-combo-fecha`, (valor)=>{ estado.fecha = valor; aplicarFiltros(estado); renderDetalle(prefijo, estado); });
}

// Carga filas nuevas (al cambiar de período/cliente) — resetea filtros y
// paginación.
export function cargarFilasDetalle(prefijo, estado, filas){
  estado.filas = filas || [];
  estado.busqueda = ""; estado.fecha = ""; estado.zona = ""; estado.tamano = ""; estado.tipo = "";
  const buscador = document.getElementById(`${prefijo}-detalle-buscar`);
  if(buscador) buscador.value = "";
  repoblarComboFecha(prefijo, estado);
  repoblarComboTipo(prefijo, estado);
  aplicarFiltros(estado);
  renderDetalle(prefijo, estado);
}

// Engancha los controles UNA SOLA VEZ (se llama desde montarVistaLiquidacion).
function vincularDetalle(prefijo, estado, zonasDisponibles){
  // Mismo catálogo que ya se usa para el combo de filtro de Zona, fijado
  // una sola vez acá -- de ahí sale el orden canónico (ver colorZona más
  // arriba) para que el color de cada zona sea siempre el mismo.
  estado.ordenZonas = zonasDisponibles || [];
  // Pedido 2026-12-14: Fecha/Tipo/Zona/Tamaño dejan de mostrarse como 4
  // combos sueltos uno al lado del otro -- se unifican en el mismo botón
  // "Filtrar" (crearPopoverGenerico) que usa el resto de la plataforma.
  // Ese popover agrega SOLO (ver agregarLimpiarFiltros en combos.js) su
  // propio "Limpiar filtros" -- ya no hace falta el botón manual de antes.
  crearPopoverGenerico(`${prefijo}-popover-filtros-detalle`);
  let debounce = null;
  document.getElementById(`${prefijo}-detalle-buscar`).addEventListener("input", (e)=>{
    estado.busqueda = e.target.value.trim();
    clearTimeout(debounce);
    debounce = setTimeout(()=>{ aplicarFiltros(estado); renderDetalle(prefijo, estado); }, 300);
  });
  // `agregarOpcionesCombo` SIEMPRE antes de `crearComboGenerico` para ese
  // mismo combo: los listeners de cada <li> se enganchan una sola vez al
  // crearse el combo, así que un <li> agregado después quedaría sin click.
  // "Sin cordón asignar" siempre se ofrece (no viene de `zonasDisponibles`,
  // que es el catálogo fijo de Configuración → Cordones) — bug real
  // 2026-11-28: un envío sin cordón no se podía aislar en este filtro,
  // aunque detalle_liquidacion_cliente() ya expone ese valor de `zona`
  // desde la migración que agrega este mismo combo.
  const opcionesZona = [...(zonasDisponibles || []), "Sin cordón asignar"];
  agregarOpcionesCombo(`${prefijo}-combo-zona`, opcionesZona.map(z => ({ valor: z, texto: z })));
  crearComboGenerico(`${prefijo}-combo-zona`, (valor)=>{ estado.zona = valor; aplicarFiltros(estado); renderDetalle(prefijo, estado); });
  crearComboGenerico(`${prefijo}-combo-tamano`, (valor)=>{ estado.tamano = valor; aplicarFiltros(estado); renderDetalle(prefijo, estado); });
  crearComboGenerico(`${prefijo}-combo-pagina`, (valor)=>{ estado.tamanoPagina = Number(valor) || 25; estado.pagina = 0; renderDetalle(prefijo, estado); });
  document.getElementById(`${prefijo}-btn-detalle-anterior`).addEventListener("click", ()=>{
    if(estado.pagina <= 0) return; estado.pagina--; renderDetalle(prefijo, estado);
  });
  document.getElementById(`${prefijo}-btn-detalle-siguiente`).addEventListener("click", ()=>{
    const totalPaginas = Math.max(1, Math.ceil(estado.filtradas.length / estado.tamanoPagina));
    if(estado.pagina >= totalPaginas - 1) return; estado.pagina++; renderDetalle(prefijo, estado);
  });
  // Delegado una sola vez acá (no en renderDetalle, que se llama en cada
  // filtro/página) -- igual criterio que el resto de los listeners de esta
  // función. `estado.onEditar` lo setea liquidacion-clientes.js; en Mis
  // Liquidaciones queda null y el click simplemente no hace nada (tampoco
  // debería haber botones ahí, conEdicion queda false).
  document.getElementById(`${prefijo}-tabla-detalle`).addEventListener("click", (e)=>{
    const btn = e.target.closest(".btn-icono-chico.editar");
    if(!btn || btn.disabled || !estado.onEditar) return;
    const idInterno = btn.dataset.idInterno;
    const fila = estado.filas.find(f => f.id_interno === idInterno);
    if(fila) estado.onEditar(fila);
  });
}

// ===================== Esqueleto de la pantalla =====================
// Pedido 2026-11-25 (3ra vuelta): 2 tarjetas SEPARADAS (antes, todo vivía
// en un único .card) — encabezado + resumen por un lado, Detalle de
// envíos por el otro, igual a la referencia.

// `opciones.conAcciones` agrega el footer de Guardar borrador/Confirmar
// liquidación (Liquidación Clientes admin); Mis Liquidaciones no lo pasa.
export function montarVistaLiquidacion(contenedorId, prefijo, opciones){
  opciones = opciones || {};
  const cont = document.getElementById(contenedorId);
  cont.innerHTML = `
    <div class="card">
      <div class="liquidacion-header-unificado">
        <div class="liquidacion-header-datos">
          <div class="liquidacion-header-titulo-fila">
            <h2 id="${prefijo}-nombre"></h2>
            <span class="liq-chip liq-chip-gris" id="${prefijo}-chip-servicio"></span>
            <span class="liq-chip liq-chip-dorado" id="${prefijo}-chip-tipo"></span>
            <span id="${prefijo}-estado"></span>
          </div>
          <div class="liquidacion-header-fechas">
            <i data-lucide="calendar"></i>
            <span>Fecha inicio: <strong id="${prefijo}-fecha-inicio"></strong></span>
            <span class="liquidacion-header-fechas-sep">|</span>
            <span>Fecha fin: <strong id="${prefijo}-fecha-fin"></strong></span>
          </div>
        </div>
        <div class="liquidacion-header-resumen">
          <div class="liquidacion-header-resumen-total">
            <div class="liquidacion-header-resumen-dato">
              <span class="liquidacion-header-resumen-dato-icono"><i data-lucide="package"></i></span>
              <span class="liquidacion-header-resumen-dato-texto">
                <span class="liquidacion-header-resumen-label">Total envíos</span>
                <span class="liquidacion-header-resumen-valor" id="${prefijo}-total-paquetes">—</span>
              </span>
            </div>
            <div class="liquidacion-header-resumen-dato liquidacion-header-resumen-destacado">
              <span class="liquidacion-header-resumen-dato-icono"><i data-lucide="circle-dollar-sign"></i></span>
              <span class="liquidacion-header-resumen-dato-texto">
                <span class="liquidacion-header-resumen-label">Monto total a pagar</span>
                <span class="liquidacion-header-resumen-valor" id="${prefijo}-monto-a-pagar">—</span>
              </span>
            </div>
          </div>
          ${opciones.conAcciones ? `
            <button type="button" class="btn-icono" id="${prefijo}-btn-guardar-borrador" data-tip="Guardar borrador" hidden><i data-lucide="save"></i></button>
            <button type="button" class="btn-icono btn-icono-dorado" id="${prefijo}-btn-confirmar" data-tip="Confirmar liquidación" hidden><i data-lucide="check-check"></i></button>
          ` : ""}
          <button type="button" class="btn-icono btn-icono-dorado" id="${prefijo}-btn-pdf-descargar" data-tip="Descargar PDF"><i data-lucide="download"></i></button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="liq-resumen-section-header">
        <span class="liq-resumen-section-titulo">Resumen por zonas y extras</span>
        <span class="tarjeta-resumen-aviso" id="${prefijo}-aviso-cero" hidden>
          <i data-lucide="info"></i><span class="tarjeta-resumen-aviso-texto"></span>
        </span>
      </div>
      <div class="tarjetas-resumen-liquidacion-wrap">
        <div class="tarjetas-resumen-liquidacion-fila" id="${prefijo}-tarjetas"></div>
      </div>
    </div>

    <div class="card">
      <div class="liq-detalle-header">
        <span class="liq-detalle-titulo">Detalle de liquidación</span>
        <div class="liq-detalle-subtotal-filtrado">Subtotal filtrado: <strong id="${prefijo}-detalle-subtotal-filtrado"></strong></div>
      </div>
      <div class="buscar-mas-filtrar" style="margin-bottom:10px;">
        <input id="${prefijo}-detalle-buscar" class="buscador" placeholder="Buscar por dirección, localidad o N°…" />
        <div class="combo-filtro" id="${prefijo}-popover-filtros-detalle">
          <button type="button" class="btn-filtrar" aria-haspopup="true" aria-expanded="false">
            <i data-lucide="sliders-horizontal"></i>Filtrar
          </button>
          <div class="panel-filtros-ruta" hidden>
            <div class="panel-filtros-ruta-campo">Fecha
              <div class="combo-filtro" id="${prefijo}-combo-fecha">
                <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Fecha: Todas</button>
                <ul class="combo-filtro-lista" role="listbox" hidden><li data-valor="" aria-selected="true">Todas</li></ul>
              </div>
            </div>
            <div class="panel-filtros-ruta-campo">Tipo
              <div class="combo-filtro" id="${prefijo}-combo-tipo">
                <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Tipo: Todos</button>
                <ul class="combo-filtro-lista" role="listbox" hidden><li data-valor="" aria-selected="true">Todos</li></ul>
              </div>
            </div>
            <div class="panel-filtros-ruta-campo">Zona
              <div class="combo-filtro" id="${prefijo}-combo-zona">
                <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Zona</button>
                <ul class="combo-filtro-lista" role="listbox" hidden><li data-valor="" aria-selected="true">Todas</li></ul>
              </div>
            </div>
            <div class="panel-filtros-ruta-campo">Tamaño
              <div class="combo-filtro" id="${prefijo}-combo-tamano">
                <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">Tamaño</button>
                <ul class="combo-filtro-lista" role="listbox" hidden>
                  <li data-valor="" aria-selected="true">Todos</li>
                  <li data-valor="Pequeños">Pequeños</li>
                  <li data-valor="Grandes">Grandes</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="tabla-scroll">
        <table class="tabla-detalle-liquidacion">
          <thead><tr>${COLUMNAS_DETALLE.map((c, i) => `<th${i === 0 || i === COLUMNAS_DETALLE.length - 1 ? ' class="col-num"' : ""}>${c}</th>`).join("")}${opciones.conAcciones ? `<th class="col-num" id="${prefijo}-th-opciones">Opciones</th>` : ""}</tr></thead>
          <tbody id="${prefijo}-tabla-detalle"></tbody>
        </table>
      </div>
      <div class="paginacion-envios-listado">
        <span id="${prefijo}-detalle-resumen" class="texto-muted"></span>
        <div class="paginacion-controles">
          <div class="combo-filtro" id="${prefijo}-combo-pagina">
            <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">25 / pág.</button>
            <ul class="combo-filtro-lista" role="listbox" hidden>
              <li data-valor="25" aria-selected="true">25 / pág.</li>
              <li data-valor="50">50 / pág.</li>
              <li data-valor="100">100 / pág.</li>
            </ul>
          </div>
          <button type="button" class="btn-icono" id="${prefijo}-btn-detalle-anterior"><i data-lucide="chevron-left"></i></button>
          <button type="button" class="btn-icono" id="${prefijo}-btn-detalle-siguiente"><i data-lucide="chevron-right"></i></button>
        </div>
      </div>
    </div>
  `;
  const estadoDetalle = crearEstadoDetalle();
  estadoDetalle.conEdicion = !!opciones.conAcciones;
  vincularDetalle(prefijo, estadoDetalle, opciones.zonas);
  lucide.createIcons();
  return estadoDetalle;
}

// ===================== PDF =====================

// Pedido 2026-12-13: Adicionales/Descuentos/Colectas SÍ tienen fecha
// propia -- viven en liquidacion_extras_clientes (una fila por carga,
// con su `fecha`), solo que detalle_liquidacion_cliente() (de donde sale
// `filasDetalle`) nunca las trae porque esa función solo emite Envío/
// Turbo -- hoy esas 3 categorías solo se ven como total del PERÍODO
// completo, en el resumen por zonas. Para el detalle diario del PDF se
// consultan aparte vía RPC (extras_por_dia_liquidacion_cliente, security
// definer con el mismo guard que el resto de esta pantalla) -- NUNCA un
// select directo a liquidacion_extras_clientes desde acá: esta misma
// función la usa "Mis Liquidaciones" (pantalla de CLIENTE), y la RLS de
// esa tabla es "select to authenticated using (true)" sin filtrar por
// did_cliente (pensada para la pantalla admin, que ya está protegida por
// el permiso de vista) -- un select directo desde un rol cliente quedaría
// sin ningún control real de autorización. "Colectas" se distingue por
// nombre del tipo de extra (igual criterio que el resumen, ver
// 2026-11-25e_colectas_desde_extras.sql) -- el módulo de Colectas todavía
// se está armando (pedido del usuario), así que hoy esto puede devolver
// 0 para esa categoría sin que sea un error: la estructura ya queda
// lista para cuando ese módulo cargue filas acá.
export async function cargarExtrasPorDiaLiquidacion(didCliente, fechaInicio, fechaFin){
  if(!didCliente) return [];
  const { data, error } = await sb.rpc("extras_por_dia_liquidacion_cliente", {
    p_did_cliente: didCliente, p_fecha_inicio: fechaInicio, p_fecha_fin: fechaFin,
  });
  if(error){ console.error("Error cargando extras por día para el PDF de liquidación:", error); return []; }
  return (data || []).map(e => ({
    fecha: e.fecha,
    importe: Number(e.importe) || 0,
    esColecta: e.nombre === "Colectas",
    signo: e.signo,
  }));
}

// Arma el detalle diario agregado (Fecha x Zona x Tamaño, + Turbos/
// Colectas/Adicionales/Descuentos del día) a partir del detalle itemizado
// YA CARGADO en pantalla (`filasDetalle`, Envío/Turbo) más los extras por
// día consultados aparte (`filasExtras`, ver cargarExtrasPorDiaLiquidacion).
// Todos los días del período, incluso si no tuvieron movimiento -- pedido
// 2026-12-13 (4ta vuelta, plantilla): "mostrá siempre todos los días del
// período, de la fecha de inicio a la de fin, incluso si el día tiene todo
// en cero". Aritmética en UTC a propósito (evita el corrimiento de un día
// típico de parsear "YYYY-MM-DD" con new Date() en horario local).
function generarRangoFechas(fechaInicio, fechaFin){
  const fechas = [];
  const [yi, mi, di] = fechaInicio.split("-").map(Number);
  const [yf, mf, df] = fechaFin.split("-").map(Number);
  let cursor = Date.UTC(yi, mi - 1, di);
  const fin = Date.UTC(yf, mf - 1, df);
  while(cursor <= fin){
    const d = new Date(cursor);
    fechas.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`);
    cursor += 86400000;
  }
  return fechas;
}

function armarDetalleDiarioPdf(filasDetalle, filasExtras, zonas, fechaInicio, fechaFin){
  const porFecha = new Map();
  const diaDe = (fecha) => {
    if(!porFecha.has(fecha)) porFecha.set(fecha, { fecha, porZonaTamano: {}, turbo: 0, colectas: 0, adicional: 0, descuento: 0 });
    return porFecha.get(fecha);
  };
  if(fechaInicio && fechaFin) generarRangoFechas(fechaInicio, fechaFin).forEach(diaDe);
  for(const f of (filasDetalle || [])){
    if(!f.fecha) continue;
    const reg = diaDe(f.fecha);
    if(f.tipo === "Envío"){
      const clave = `${f.zona || ""}|${f.tamano || ""}`;
      reg.porZonaTamano[clave] = (reg.porZonaTamano[clave] || 0) + 1;
    } else if(f.tipo === "Turbo"){
      reg.turbo += 1;
    }
  }
  for(const e of (filasExtras || [])){
    if(!e.fecha) continue;
    const reg = diaDe(e.fecha);
    if(e.esColecta) reg.colectas += 1;
    else if(e.signo === "descuento") reg.descuento += e.importe;
    else reg.adicional += e.importe;
  }
  const fechas = [...porFecha.keys()].sort();
  return fechas.map(fecha => {
    const reg = porFecha.get(fecha);
    const pequenos = zonas.map(z => reg.porZonaTamano[`${z}|Pequeños`] || 0);
    const grandes = zonas.map(z => reg.porZonaTamano[`${z}|Grandes`] || 0);
    const totalPaquetes = pequenos.reduce((a,b)=>a+b,0) + grandes.reduce((a,b)=>a+b,0);
    return { fecha, pequenos, grandes, totalPaquetes, turbo: reg.turbo, colectas: reg.colectas, adicional: reg.adicional, descuento: reg.descuento };
  });
}

// Paleta ÚNICA de la plantilla (pedido 2026-12-13, 4ta vuelta -- rediseño
// completo): amarillo/negro/blanco + 3 grises neutros. Nada de gris oscuro
// de tarjeta, amarillo claro de subencabezado ni beige de pills -- eso
// queda afuera a propósito.
// Exportados (pedido 2026-12-28): Liquidación Repartidores arma su propio
// PDF (encabezado más simple, sin tarjeta de cliente ni desglose diario)
// pero reusa esta misma paleta/tipografía/tabla de resumen -- para que los
// 2 PDF salgan de la misma identidad visual, no una paleta aparte.
export const PDF_DORADO = [245, 177, 6];    // #F5B106 -- acento
export const PDF_NEGRO = [0, 0, 0];         // #000000 -- texto, tarjetas, encabezados
export const PDF_BLANCO = [255, 255, 255];
export const PDF_GRIS_FILA = [245, 245, 245];  // #F5F5F5 -- filas alternas
export const PDF_GRIS_LINEA = [224, 224, 224]; // #E0E0E0 -- líneas finas
export const PDF_GRIS_TEXTO = [107, 107, 107]; // #6B6B6B -- texto secundario

// Única pastilla permitida (fondo blanco, borde amarillo 1pt, texto negro)
// -- antes había una variante gris y una dorada, afuera de la paleta.
export const CHIP_BASE = { bg: PDF_BLANCO, color: PDF_NEGRO, borde: PDF_DORADO };

// Escala tipográfica única del documento (pedido 2026-12-13, 4ta vuelta) --
// nunca se reduce para que algo entre, se ajustan anchos/saltos de línea.
export const PDF_PT_NOMBRE_CLIENTE = 16;
export const PDF_PT_TITULO_SECCION = 12;
export const PDF_PT_TABLA_CUERPO = 9;
export const PDF_PT_TABLA_HEAD = 9;
export const PDF_PT_ETIQUETA = 8;
const PDF_PT_VALOR_TARJETA = 15;

// Pastilla tipo .liq-chip de pantalla (CSS: padding 3px 10px, border-radius
// 20px, font-size 11px bold) -- jsPDF no tiene un primitivo de "chip", se
// arma a mano con un roundedRect + texto. Devuelve el x donde termina, para
// poder encadenar varios chips uno al lado del otro.
export function dibujarChip(doc, texto, x, yTop, estilo){
  doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_ETIQUETA);
  const padX = 2.6, alto = 5.4;
  const ancho = doc.getTextWidth(texto) + padX * 2;
  doc.setFillColor(...estilo.bg);
  doc.setDrawColor(...estilo.borde); doc.setLineWidth(0.25);
  doc.roundedRect(x, yTop, ancho, alto, alto / 2, alto / 2, "FD");
  doc.setTextColor(...estilo.color);
  doc.text(texto, x + padX, yTop + alto / 2 + 1.1);
  return x + ancho;
}

// Ícono de calendario dibujado a mano (sin fuente de íconos disponible en
// jsPDF) -- reproduce a trazo simple el ícono Lucide "calendar" que se ve en
// pantalla junto a las fechas. `yBase` es la línea base del texto que lo
// acompaña.
export function dibujarIconoCalendario(doc, x, yBase){
  doc.setDrawColor(...PDF_GRIS_TEXTO);
  doc.setLineWidth(0.25);
  doc.roundedRect(x, yBase - 2.6, 3.4, 3, 0.4, 0.4);
  doc.line(x, yBase - 1.5, x + 3.4, yBase - 1.5);
  doc.line(x + 0.7, yBase - 3, x + 0.7, yBase - 2.2);
  doc.line(x + 2.7, yBase - 3, x + 2.7, yBase - 2.2);
}

// El logo es un <img> normal del propio index.html (misma imagen que usa
// el sidebar) — se espera a que termine de cargar (puede no estarlo
// todavía si el PDF se pide apenas se entra a la pantalla) antes de
// pasárselo a doc.addImage(), que necesita el elemento ya resuelto.
export function cargarLogoPdf(){
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = "assets/logo-mp.png";
  });
}

// Encabezado de marca, igual en todas las páginas del PDF -- se registra
// como callback de autoTable (`didDrawPage`) porque cualquiera de las 3
// tablas puede ocupar más de una página y cada una necesita su propio
// encabezado. El pie de página (número de página) NO se dibuja acá: se
// hace en una pasada final sobre todo el documento ya armado (ver
// generarPdfLiquidacion), porque "Página X de Y" necesita conocer el total
// de páginas, que no se sabe todavía mientras se va generando.
// Pedido 2026-12-13 (4ta vuelta): el logo queda alineado al margen
// izquierdo de las tablas (antes quedaba "sangrado" hacia adentro), y
// vuelve la línea amarilla de 2pt debajo de todo el encabezado.
export function dibujarMarcoPagina(doc, logo, margen, anchoContenido){
  if(logo) doc.addImage(logo, "PNG", margen, 9, 13, 13);
  doc.setTextColor(...PDF_NEGRO);
  doc.setFont(undefined, "bold"); doc.setFontSize(13);
  doc.text("MERCADO", margen + 17, 15);
  doc.setTextColor(...PDF_DORADO);
  doc.text("PACKS", margen + 17 + doc.getTextWidth("MERCADO "), 15);
  doc.setTextColor(...PDF_GRIS_TEXTO);
  doc.setFont(undefined, "normal"); doc.setFontSize(PDF_PT_ETIQUETA);
  doc.text("Av. San Juan Bautista de la Salle 2262, CABA · (+54) 9 11 3305 1991", margen + 17, 20);

  doc.setFillColor(...PDF_DORADO);
  doc.rect(margen, 25.5, anchoContenido, 0.7, "F");
}

// Tarjeta del cliente (nombre + chips de servicio/tipo + fechas a la
// izquierda, tarjetas de totales a la derecha) -- pedido 2026-12-13 (4ta
// vuelta): las 2 columnas comparten el mismo padding arriba/abajo y quedan
// centradas verticalmente una respecto de la otra, sin importar si el
// nombre del cliente ocupa 1 o 2 líneas ni cuántos dígitos tenga el monto
// -- todo se calcula a partir del contenido real, nunca un valor fijo
// pensado para un cliente puntual. Devuelve el Y donde termina la tarjeta.
function dibujarTarjetaCliente(doc, { cliente, servicio, fechaInicio, fechaFin, totalPaquetes, montoAPagar, x, y, ancho }){
  // Pedido 2026-12-13 (5ta vuelta): "como estaba antes" -- nombre + chips
  // en la MISMA línea (no cada uno en su propia fila) y fechas debajo, 2
  // líneas en total -- la versión de 3 filas apiladas (nombre / chips /
  // fechas) de la vuelta anterior quedaba demasiado alta. Se mantiene el
  // recuadro con borde y el ancho dinámico de las tarjetas de totales
  // (eso sí estaba bien).
  const PAD = 4;
  const servicioLabel = servicio === "fulfillment" ? "Fulfillment" : "Última milla";
  const tipoLabel = servicio === "fulfillment" ? "Liquidación Mensual" : "Liquidación Semanal";

  // Columna derecha: ambas tarjetas de totales con el MISMO ancho, lo
  // bastante grande como para no cortar ni la etiqueta más larga ni el
  // valor más largo de las 2 (crece solo, nunca se achica la letra).
  const tarjetasInfo = [
    { label: "TOTAL ENVÍOS", valor: String(totalPaquetes || 0) },
    { label: "MONTO TOTAL A PAGAR", valor: formatearMoneda(montoAPagar || 0) },
  ];
  let anchoTarjeta = 0;
  tarjetasInfo.forEach(t => {
    doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_ETIQUETA);
    const wLabel = doc.getTextWidth(t.label);
    doc.setFontSize(PDF_PT_VALOR_TARJETA);
    const wValor = doc.getTextWidth(t.valor);
    anchoTarjeta = Math.max(anchoTarjeta, wLabel, wValor);
  });
  anchoTarjeta += 10;
  const gapTarjetas = 4;
  const altoTarjeta = 15;
  const anchoColumnaDerecha = anchoTarjeta * 2 + gapTarjetas;

  // Pedido 2026-12-13 (7ma vuelta): "no debe quedar en 3 líneas" -- nunca
  // se pasan los chips a una segunda línea. Nombre + chip de servicio
  // ("Última milla"/"Fulfillment") son fijos en la primera línea; el chip
  // de TIPO de liquidación ("Liquidación Semanal/Mensual") se dibuja solo
  // si entra en lo que queda de esa línea -- si no entra (monto grande =
  // tarjetas más anchas = columna izquierda más angosta), se omite en vez
  // de romper el layout a 2/3 líneas.
  const gapColumnas = 6;
  const anchoColumnaIzquierda = ancho - 2 * PAD - anchoColumnaDerecha - gapColumnas;
  const PAD_CHIP = 2.6; // mismo padX que dibujarChip()
  doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_NOMBRE_CLIENTE);
  const nombreTexto = tituloTexto(cliente) || "";
  const anchoNombre = doc.getTextWidth(nombreTexto);
  doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_ETIQUETA);
  const anchoChip1 = doc.getTextWidth(servicioLabel) + PAD_CHIP * 2;
  const anchoChip2 = doc.getTextWidth(tipoLabel) + PAD_CHIP * 2;
  const anchoConAmbosChips = anchoNombre + 4 + anchoChip1 + 3 + anchoChip2;
  const mostrarChipTipo = anchoConAmbosChips <= anchoColumnaIzquierda;

  const altoLineaNombre = 7;
  const altoChips = 5.4;
  const altoFila1 = Math.max(altoLineaNombre, altoChips);
  const altoFechas = 5;
  const gapFilas = 2.5;
  const altoColumnaIzquierda = altoFila1 + gapFilas + altoFechas;

  const altoContenido = Math.max(altoColumnaIzquierda, altoTarjeta);
  const RADIO = 2.2; // "mismo radio (8px) que las tarjetas internas"
  const altoCaja = altoContenido + PAD * 2;

  doc.setDrawColor(...PDF_GRIS_LINEA);
  doc.setLineWidth(0.3);
  doc.roundedRect(x, y, ancho, altoCaja, RADIO, RADIO, "S");

  // --- columna izquierda, centrada verticalmente ---
  let yIzq = y + PAD + (altoContenido - altoColumnaIzquierda) / 2;
  doc.setTextColor(...PDF_NEGRO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_NOMBRE_CLIENTE);
  doc.text(nombreTexto, x + PAD, yIzq + altoLineaNombre * 0.72);
  let xChip = x + PAD + anchoNombre + 4;
  const yChipTop = yIzq + (altoFila1 - altoChips) / 2;
  xChip = dibujarChip(doc, servicioLabel, xChip, yChipTop, CHIP_BASE) + 3;
  if(mostrarChipTipo) dibujarChip(doc, tipoLabel, xChip, yChipTop, CHIP_BASE);
  yIzq += altoFila1 + gapFilas;

  // Pedido 2026-12-13 (7ma vuelta): separación entre "Fecha inicio" y
  // "Fecha fin" más chica (antes 4mm a cada lado del "|", 8mm en total).
  const yFechaBase = yIzq + altoFechas * 0.8;
  dibujarIconoCalendario(doc, x + PAD, yFechaBase);
  doc.setFont(undefined, "normal"); doc.setFontSize(9); doc.setTextColor(...PDF_GRIS_TEXTO);
  let xFecha = x + PAD + 5;
  const textoFechaInicio = `Fecha inicio: ${formatearFecha(fechaInicio)}`;
  doc.text(textoFechaInicio, xFecha, yFechaBase);
  xFecha += doc.getTextWidth(textoFechaInicio) + 2;
  doc.text("|", xFecha, yFechaBase);
  xFecha += doc.getTextWidth("|") + 2;
  doc.text(`Fecha fin: ${formatearFecha(fechaFin)}`, xFecha, yFechaBase);

  // --- columna derecha, centrada verticalmente -- fondo negro, etiqueta
  // blanca, valor amarillo, igual que en pantalla ---
  const xDerecha = x + ancho - PAD - anchoColumnaDerecha;
  const yTarjetas = y + PAD + (altoContenido - altoTarjeta) / 2;
  tarjetasInfo.forEach((t, i) => {
    const xT = xDerecha + i * (anchoTarjeta + gapTarjetas);
    const xCentro = xT + anchoTarjeta / 2;
    doc.setFillColor(...PDF_NEGRO);
    doc.roundedRect(xT, yTarjetas, anchoTarjeta, altoTarjeta, RADIO, RADIO, "F");
    doc.setTextColor(...PDF_BLANCO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_ETIQUETA);
    doc.text(t.label, xCentro, yTarjetas + 5.8, { align: "center" });
    doc.setTextColor(...PDF_DORADO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_VALOR_TARJETA);
    doc.text(t.valor, xCentro, yTarjetas + 11.8, { align: "center" });
  });

  return y + altoCaja;
}

// Un único didDrawCell combinado para cada tabla: la barra amarilla de 2pt
// debajo de la última fila de encabezado (`filaHeadConLinea`, 0-based
// dentro de `head`) + las líneas horizontales del cuerpo (finas entre
// ítems, gruesas para separar grupos). Siempre ancladas a UNA sola columna
// que exista en TODAS las filas (nunca la primera, por si tiene una celda
// combinada con rowSpan que no exista en todas) para que la línea salga de
// punta a punta sin cortes.
function hookLineasTabla(doc, { x, ancho, columnaAncla, filaHeadConLinea = 0, filaTotal, esSeparadorGrueso, anchoDesdeColumna }){
  return (data) => {
    if(data.section === "head" && data.row.index === filaHeadConLinea && data.column.index === columnaAncla){
      doc.setFillColor(...PDF_DORADO);
      doc.rect(x, data.cell.y + data.cell.height - 0.7, ancho, 0.7, "F");
      return;
    }
    if(data.section === "body" && data.column.index === columnaAncla){
      if(filaTotal != null && data.row.index === filaTotal) return;
      const grueso = esSeparadorGrueso ? esSeparadorGrueso(data.row.index) : false;
      // Bug real (8va vuelta): las líneas finas entre ítems de un mismo
      // grupo (ej. Turbos/Colectas/Adicionales/Descuentos bajo "Extras") NO
      // arrancan en la columna de Grupo -- si entraran ahí, para cualquier
      // tamaño de grupo terminaban cruzando (o, si se las saltaba del todo,
      // haciendo ver "sueltos" a un par de ítems en el medio) el texto
      // centrado verticalmente de la celda combinada (rowSpan). Arrancando
      // recién en la columna siguiente (Item), la celda de Grupo nunca tiene
      // una línea adentro, sea cual sea N, y los 4 ítems se ven igual de
      // "combinados" entre sí. La línea gruesa (fin de grupo) sí va de punta
      // a punta -- ahí no hay texto centrado que pueda cortar.
      const xInicio = grueso || anchoDesdeColumna == null ? x : data.row.cells[anchoDesdeColumna].x;
      doc.setDrawColor(...(grueso ? PDF_NEGRO : PDF_GRIS_LINEA));
      doc.setLineWidth(grueso ? 0.35 : 0.25);
      doc.line(xInicio, data.cell.y + data.cell.height, x + ancho, data.cell.y + data.cell.height);
    }
  };
}

// Tabla "RESUMEN POR ZONAS Y EXTRAS" -- encabezado negro/blanco con línea
// amarilla debajo, Grupo/Item a la izquierda y Cant./Precio Unit./Monto a
// la derecha (en cabecera Y filas), filas alternas blanco/#F5F5F5, línea
// fina gris entre ítems y línea negra de 1pt entre un grupo y el
// siguiente, fila TOTAL final en amarillo. 100% dinámica: la cantidad de
// grupos/zonas la define `filasResumen`, nunca un valor fijo.
export function dibujarTablaResumen(doc, { filasResumen, totalPaquetes, montoAPagar, x, y, ancho, dibujarEncabezado }){
  const grupos = agruparFilasResumen(filasResumen || []);
  const filas = [];
  const esUltimaDeGrupo = [];
  grupos.forEach(g => {
    const n = g.filas.length;
    g.filas.forEach((f, i) => {
      const fila = [
        f.item,
        f.cantidad == null ? "-" : f.cantidad,
        f.precio == null ? "-" : formatearMoneda(f.precio),
        formatearMoneda(f.monto),
      ];
      // Bug real (4ta vuelta): acá había un `: ""` para las filas de
      // continuación del grupo -- jspdf-autotable espera que esas filas
      // tengan MENOS elementos (el hueco lo cubre el rowSpan de la fila de
      // arriba), nunca una celda vacía propia. Esa celda de más corría
      // todas las columnas siguientes una posición a la derecha.
      if(i === 0) fila.unshift({ content: g.grupo, rowSpan: n, styles: { valign: "middle", fontStyle: "bold", halign: "left" } });
      filas.push(fila);
      esUltimaDeGrupo.push(i === n - 1);
    });
  });
  const estiloTotal = { fontStyle: "bold", fillColor: PDF_DORADO, textColor: PDF_NEGRO };
  filas.push([
    { content: "TOTAL", colSpan: 2, styles: { ...estiloTotal, halign: "left" } },
    { content: String(totalPaquetes || 0), styles: { ...estiloTotal, halign: "right" } },
    { content: "-", styles: { ...estiloTotal, halign: "right" } },
    { content: formatearMoneda(montoAPagar || 0), styles: { ...estiloTotal, halign: "right" } },
  ]);
  const indiceFilaTotal = filas.length - 1;

  doc.autoTable({
    startY: y,
    margin: { top: 32, bottom: 14, left: x, right: x },
    head: [[
      { content: "Grupo", styles: { halign: "left" } },
      { content: "Item", styles: { halign: "left" } },
      { content: "Cant.", styles: { halign: "right" } },
      { content: "Precio Unit.", styles: { halign: "right" } },
      { content: "Monto", styles: { halign: "right" } },
    ]],
    body: filas,
    columnStyles: { 0: { halign: "left" }, 1: { halign: "left" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } },
    styles: { font: "helvetica", fontSize: PDF_PT_TABLA_CUERPO, cellPadding: 1.8, minCellHeight: MIN_ALTO_FILA, textColor: PDF_NEGRO, lineWidth: 0 },
    headStyles: { fillColor: PDF_NEGRO, textColor: PDF_BLANCO, fontStyle: "bold", fontSize: PDF_PT_TABLA_HEAD, cellPadding: 1.8, minCellHeight: MIN_ALTO_FILA_HEAD },
    alternateRowStyles: { fillColor: PDF_GRIS_FILA },
    theme: "plain",
    didDrawCell: hookLineasTabla(doc, { x, ancho, columnaAncla: 4, filaTotal: indiceFilaTotal, esSeparadorGrueso: (i) => esUltimaDeGrupo[i], anchoDesdeColumna: 1 }),
    didDrawPage: dibujarEncabezado,
  });
  return doc.lastAutoTable.finalY;
}

// Pedido 2026-12-13 (5ta vuelta): "más compacta, no con bordes y alturas
// excesivas" -- filas y encabezados de las 3 tablas se achican (antes
// 7.2mm con 2.2-2.4mm de padding, ahora 6mm con 1.8mm).
export const MIN_ALTO_FILA = 6;
export const MIN_ALTO_FILA_HEAD = 6;

export function estimarAltoTabla(cantFilas, cantFilasHead){
  return (cantFilas + cantFilasHead) * MIN_ALTO_FILA + 10;
}

// Antes de escribir el título + tabla de una sección, si NO entra en lo que
// queda de la página actual ni siquiera el título + unas pocas filas, se
// fuerza el salto -- así ningún título queda huérfano al pie de una página
// (sin ninguna fila debajo). Si lo que queda SÍ alcanza para un arranque
// razonable, se deja que la tabla empiece ahí y jspdf-autotable la parta
// sola más adelante si hace falta -- forzar el salto cuando la tabla
// ENTERA no entra (como se hacía antes) dejaba un hueco en blanco enorme en
// el resto de la página por cada tabla larga (bug real 2026-12-29, PDF de
// Yamila Russo: la de detalle tenía 34 filas, no entraba completa después
// del resumen, y saltaba de página dejando ~130mm en blanco en la anterior
// aunque entraban de sobra el título y una docena de filas).
const FILAS_MINIMAS_ARRANQUE_SECCION = 3;
export function asegurarSeccionEntera(doc, { y, alturaEstimada, altoPaginaDoc, margenInferior, dibujarEncabezado, yInicialPagina }){
  const espacioRestante = altoPaginaDoc - margenInferior - y;
  const espacioPaginaCompleta = altoPaginaDoc - margenInferior - yInicialPagina;
  // `alturaEstimada` ya viene como (cantFilas+cantFilasHead)*MIN_ALTO_FILA+10+10
  // -- la altura mínima para no dejar un título huérfano es muchísimo menor:
  // alcanza con que entren el título + un puñado de filas, no la tabla entera.
  const alturaMinimaArranque = Math.min(alturaEstimada, FILAS_MINIMAS_ARRANQUE_SECCION * MIN_ALTO_FILA + MIN_ALTO_FILA_HEAD + 20);
  if(espacioRestante < alturaMinimaArranque && alturaMinimaArranque <= espacioPaginaCompleta){
    doc.addPage();
    dibujarEncabezado();
    return yInicialPagina;
  }
  return y;
}

// Tabla A "ENVÍOS POR DÍA" -- Fecha + Peq./Gra. por cada zona (la cantidad
// de zonas la define el cliente, nunca hardcodeada), fila TOTAL que debe
// coincidir con el resumen.
function dibujarTablaEnvios(doc, { diario, zonas, x, y, ancho, dibujarEncabezado }){
  const headFila1 = [{ content: "Fecha", rowSpan: 2, styles: { valign: "middle", halign: "left" } }];
  zonas.forEach(z => headFila1.push({ content: z, colSpan: 2, styles: { halign: "center" } }));
  const headFila2 = [];
  zonas.forEach(() => {
    // Pedido 2026-12-13 (5ta vuelta): el subencabezado iba en #1A1A1A para
    // distinguirse de la fila de arriba, pero con la fila ya achicada se
    // veía como un error (negro en unas celdas, gris en otras) -- las 2
    // filas de encabezado quedan en el mismo negro sólido.
    headFila2.push({ content: "Peq.", styles: { halign: "center" } });
    headFila2.push({ content: "Gra.", styles: { halign: "center" } });
  });

  const totales = zonas.map(() => ({ peq: 0, gra: 0 }));
  const body = diario.map(d => {
    const fila = [formatearFecha(d.fecha)];
    zonas.forEach((z, i) => {
      fila.push(d.pequenos[i] || 0);
      fila.push(d.grandes[i] || 0);
      totales[i].peq += d.pequenos[i] || 0;
      totales[i].gra += d.grandes[i] || 0;
    });
    return fila;
  });
  const estiloTotal = { fontStyle: "bold", fillColor: PDF_DORADO, textColor: PDF_NEGRO };
  const filaTotal = [{ content: "TOTAL", styles: { ...estiloTotal, halign: "left" } }];
  totales.forEach(t => {
    filaTotal.push({ content: String(t.peq), styles: { ...estiloTotal, halign: "center" } });
    filaTotal.push({ content: String(t.gra), styles: { ...estiloTotal, halign: "center" } });
  });
  body.push(filaTotal);
  const indiceTotal = body.length - 1;

  const totalColumnas = 1 + zonas.length * 2;
  doc.autoTable({
    startY: y,
    margin: { top: 32, bottom: 14, left: x, right: x },
    head: [headFila1, headFila2],
    body,
    columnStyles: { 0: { halign: "left" } },
    styles: { font: "helvetica", fontSize: PDF_PT_TABLA_CUERPO, cellPadding: 1.8, minCellHeight: MIN_ALTO_FILA, textColor: PDF_NEGRO, halign: "center", lineWidth: 0 },
    headStyles: { fillColor: PDF_NEGRO, textColor: PDF_BLANCO, fontStyle: "bold", fontSize: PDF_PT_TABLA_HEAD, cellPadding: 1.8, minCellHeight: MIN_ALTO_FILA_HEAD },
    alternateRowStyles: { fillColor: PDF_GRIS_FILA },
    theme: "plain",
    // La línea amarilla va debajo de la 2da fila de encabezado (Peq./Gra.)
    // -- la columna ancla es la ÚLTIMA (nunca la 0 = "Fecha", que tiene
    // rowSpan:2 y por eso no genera una celda propia en esa fila).
    didDrawCell: hookLineasTabla(doc, { x, ancho, columnaAncla: totalColumnas - 1, filaHeadConLinea: 1, filaTotal: indiceTotal }),
    didDrawPage: dibujarEncabezado,
  });
  return doc.lastAutoTable.finalY;
}

// Tabla B "EXTRAS POR DÍA" -- Turbos/Colectas en 0 cuando no hay dato,
// Adicionales/Descuentos en "-" cuando no hay dato (mismo criterio en
// cualquier cliente, incluso uno sin ningún extra en todo el período: se
// ve igual, solo que todo en cero/"-").
function dibujarTablaExtras(doc, { diario, x, y, ancho, dibujarEncabezado }){
  let totTurbo = 0, totColectas = 0, totAdic = 0, totDesc = 0;
  const body = diario.map(d => {
    totTurbo += d.turbo || 0; totColectas += d.colectas || 0; totAdic += d.adicional || 0; totDesc += d.descuento || 0;
    return [
      formatearFecha(d.fecha),
      String(d.turbo || 0),
      String(d.colectas || 0),
      d.adicional ? formatearMoneda(d.adicional) : "-",
      d.descuento ? formatearMoneda(d.descuento) : "-",
    ];
  });
  const estiloTotal = { fontStyle: "bold", fillColor: PDF_DORADO, textColor: PDF_NEGRO };
  body.push([
    { content: "TOTAL", styles: { ...estiloTotal, halign: "left" } },
    { content: String(totTurbo), styles: { ...estiloTotal, halign: "center" } },
    { content: String(totColectas), styles: { ...estiloTotal, halign: "center" } },
    { content: totAdic ? formatearMoneda(totAdic) : "-", styles: { ...estiloTotal, halign: "center" } },
    { content: totDesc ? formatearMoneda(totDesc) : "-", styles: { ...estiloTotal, halign: "center" } },
  ]);
  const indiceTotal = body.length - 1;

  doc.autoTable({
    startY: y,
    margin: { top: 32, bottom: 14, left: x, right: x },
    head: [[
      { content: "Fecha", styles: { halign: "left" } },
      { content: "Turbos", styles: { halign: "center" } },
      { content: "Colectas", styles: { halign: "center" } },
      { content: "Adicionales", styles: { halign: "center" } },
      { content: "Descuentos", styles: { halign: "center" } },
    ]],
    body,
    columnStyles: { 0: { halign: "left" }, 1: { halign: "center" }, 2: { halign: "center" }, 3: { halign: "center" }, 4: { halign: "center" } },
    styles: { font: "helvetica", fontSize: PDF_PT_TABLA_CUERPO, cellPadding: 1.8, minCellHeight: MIN_ALTO_FILA, textColor: PDF_NEGRO, lineWidth: 0 },
    headStyles: { fillColor: PDF_NEGRO, textColor: PDF_BLANCO, fontStyle: "bold", fontSize: PDF_PT_TABLA_HEAD, cellPadding: 1.8, minCellHeight: MIN_ALTO_FILA_HEAD },
    alternateRowStyles: { fillColor: PDF_GRIS_FILA },
    theme: "plain",
    didDrawCell: hookLineasTabla(doc, { x, ancho, columnaAncla: 4, filaTotal: indiceTotal }),
    didDrawPage: dibujarEncabezado,
  });
  return doc.lastAutoTable.finalY;
}

export async function generarPdfLiquidacion({ cliente, servicio, fechaInicio, fechaFin, filasResumen, filasDetalle, filasExtras, totalPaquetes, montoAPagar, accion }){
  const { jsPDF } = window.jspdf;
  // Formato vertical -- si el cliente tiene muchas zonas o el período es
  // largo (ej. mensuales de Fulfillment), autoTable sigue el salto de
  // página solo, nunca recorta contenido ni reduce letra para que entre.
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const anchoPagina = doc.internal.pageSize.getWidth();
  const altoPaginaDoc = doc.internal.pageSize.getHeight();
  const MARGEN = 10;
  const Y_INICIAL_PAGINA = 32;
  const MARGEN_INFERIOR = 14;
  const anchoContenido = anchoPagina - MARGEN * 2;
  // "Fulfillment" (Almacenamiento/Armado) no es una zona de envíos -- se
  // excluye acá igual que "Extras", para que no aparezca como una columna
  // Peq./Gra. más (siempre en cero) en la tabla "Envíos por día".
  const zonas = agruparFilasResumen(filasResumen || []).filter(g => g.grupo !== "Extras" && g.grupo !== "Fulfillment").map(g => g.grupo);
  const logo = await cargarLogoPdf();
  const dibujarEncabezado = () => dibujarMarcoPagina(doc, logo, MARGEN, anchoContenido);

  dibujarEncabezado();
  let y = Y_INICIAL_PAGINA;

  // Pedido 2026-12-13 (5ta vuelta): el espacio ANTES de cada título de
  // sección tiene que alcanzar para su propio ascendente (12pt bold) sin
  // quedar pegado a la tabla de arriba -- antes la separación entre tabla
  // A y B media literal "20px" (5mm) y el título quedaba encima de la
  // grilla. Un solo valor consistente para las 3 secciones.
  const SEPARACION_SECCION = 9;

  // ---- Tarjeta del cliente ----
  y = dibujarTarjetaCliente(doc, { cliente, servicio, fechaInicio, fechaFin, totalPaquetes, montoAPagar, x: MARGEN, y, ancho: anchoContenido });
  y += SEPARACION_SECCION;

  // ---- RESUMEN POR ZONAS Y EXTRAS ----
  const grupos = agruparFilasResumen(filasResumen || []);
  const cantFilasResumen = grupos.reduce((acc, g) => acc + g.filas.length, 0) + 1 /* TOTAL */;
  y = asegurarSeccionEntera(doc, { y, alturaEstimada: estimarAltoTabla(cantFilasResumen, 1) + 10, altoPaginaDoc, margenInferior: MARGEN_INFERIOR, dibujarEncabezado, yInicialPagina: Y_INICIAL_PAGINA });
  doc.setTextColor(...PDF_NEGRO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_TITULO_SECCION);
  doc.text("RESUMEN POR ZONAS Y EXTRAS", MARGEN, y);
  y += 6;
  y = dibujarTablaResumen(doc, { filasResumen, totalPaquetes, montoAPagar, x: MARGEN, y, ancho: anchoContenido, dibujarEncabezado });
  y += SEPARACION_SECCION;

  // ---- ENVÍOS POR DÍA / EXTRAS POR DÍA (tablas separadas) ----
  const diario = armarDetalleDiarioPdf(filasDetalle || [], filasExtras || [], zonas, fechaInicio, fechaFin);
  // Pedido 2026-12-13: un día sin ningún movimiento real (todo en cero) no
  // se muestra -- se filtra de forma INDEPENDIENTE para cada tabla, porque
  // un día puede tener envíos sin extras (o al revés) en el mismo período.
  const diarioEnvios = diario.filter(d => d.totalPaquetes > 0);
  const diarioExtras = diario.filter(d => (d.turbo || 0) > 0 || (d.colectas || 0) > 0 || (d.adicional || 0) > 0 || (d.descuento || 0) > 0);

  const cantFilasEnvios = diarioEnvios.length + 1;
  y = asegurarSeccionEntera(doc, { y, alturaEstimada: estimarAltoTabla(cantFilasEnvios, 2) + 10, altoPaginaDoc, margenInferior: MARGEN_INFERIOR, dibujarEncabezado, yInicialPagina: Y_INICIAL_PAGINA });
  doc.setTextColor(...PDF_NEGRO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_TITULO_SECCION);
  doc.text("ENVÍOS POR DÍA", MARGEN, y);
  y += 6;
  y = dibujarTablaEnvios(doc, { diario: diarioEnvios, zonas, x: MARGEN, y, ancho: anchoContenido, dibujarEncabezado });
  y += SEPARACION_SECCION;

  const cantFilasExtras = diarioExtras.length + 1;
  y = asegurarSeccionEntera(doc, { y, alturaEstimada: estimarAltoTabla(cantFilasExtras, 1) + 10, altoPaginaDoc, margenInferior: MARGEN_INFERIOR, dibujarEncabezado, yInicialPagina: Y_INICIAL_PAGINA });
  doc.setTextColor(...PDF_NEGRO); doc.setFont(undefined, "bold"); doc.setFontSize(PDF_PT_TITULO_SECCION);
  doc.text("EXTRAS POR DÍA", MARGEN, y);
  y += 6;
  dibujarTablaExtras(doc, { diario: diarioExtras, x: MARGEN, y, ancho: anchoContenido, dibujarEncabezado });

  // ---- Pie de página en una pasada final -- recién acá se conoce el total
  // de páginas, necesario para "Página X de Y" ----
  const totalPaginas = doc.internal.getNumberOfPages();
  for(let p = 1; p <= totalPaginas; p++){
    doc.setPage(p);
    doc.setFontSize(PDF_PT_ETIQUETA); doc.setTextColor(...PDF_GRIS_TEXTO); doc.setFont(undefined, "normal");
    doc.text(`Mercado Packs · Liquidación ${tituloTexto(cliente) || ""}`, MARGEN, altoPaginaDoc - 7);
    doc.text(`Página ${p} de ${totalPaginas}`, anchoPagina - MARGEN, altoPaginaDoc - 7, { align: "right" });
  }

  const nombreArchivo = `Liquidacion ${tituloTexto(cliente) || ""} ${fechaInicio} a ${fechaFin}.pdf`;
  // Pedido 2026-12-28: "doc" devuelve el documento sin guardarlo/abrirlo --
  // lo usa la descarga masiva (ver generarPdfMasivoClientes en
  // liquidacion-clientes.js) para armar un .zip con un PDF por cliente, sin
  // reimplementar el armado del PDF.
  if(accion === "doc") return doc;
  if(accion === "descargar") doc.save(nombreArchivo);
  else window.open(doc.output("bloburl"), "_blank");
}

// Llama `fn` para cada elemento de `items`, pero nunca con más de `limite`
// promesas en vuelo a la vez -- evita que un período con muchas filas
// dispare cientos de consultas simultáneas a Supabase. Compartido entre
// Liquidación Clientes y Repartidores (masivo: liquidar/descargar todos).
export async function mapConLimite(items, limite, fn){
  const resultados = new Array(items.length);
  let siguiente = 0;
  async function worker(){
    while(siguiente < items.length){
      const i = siguiente++;
      resultados[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, items.length) }, worker));
  return resultados;
}
