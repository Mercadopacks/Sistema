// Liquidación Clientes (períodos, resumen matriz, detalle itemizado,
// guardar/confirmar/anular) — sacado de index.html en la Etapa 7b de
// migración a ES Modules (2026-11-25).
import { sb, selectTodasLasFilas } from "../core/supabase.js";
import { formatearFecha, formatearFechaHora, formatearMoneda, tituloTexto } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico } from "../ui/combos.js";
import { fechaART, lunesDeSemana } from "../core/fechas.js";
import { navegarA } from "../core/navegacion.js";
import { abmCordones } from "../admin/abm-simple.js";
import { abrirModalAbm } from "../ui/modal-abm.js";
import { montarVistaLiquidacion, renderResumenLiquidacion, cargarFilasDetalle, generarPdfLiquidacion, cargarExtrasPorDiaLiquidacion, mapConLimite } from "../ui/liquidacion-vista.js";

// Bug real 2026-11-26 (seguimiento): "Monto total a pagar" y las
// tarjetas de resumen salían de 2 consultas SQL independientes
// (calcular_totales_liquidacion_cliente() y resumen_matriz_liquidacion_
// cliente()) que podían divergir en silencio — ej. un envío sin precio
// configurado para su tamaño/cordón: cuenta para una pero la otra no le
// genera ninguna fila de zona al no tener con qué cruzar. Consolidado en
// UNA sola fuente: esta función deriva TODO (lo que se ve en pantalla Y
// lo que se guarda al confirmar) de las mismas filas de resumen_matriz_
// liquidacion_cliente() — calcular_totales_liquidacion_cliente() ya NO
// se usa en esta pantalla. Colectas se suman dentro de "Adicionales" al
// persistir (liquidaciones_clientes no tiene una columna aparte para
// colectas — las tarjetas sí la muestran separada, es solo una
// distinción visual, no de almacenamiento).
function totalesDesdeMatriz(matrizFilas){
  const porItem = (nombre) => (matrizFilas || []).find(f => f.grupo === "Extras" && f.item === nombre) || { cantidad: 0, monto: 0 };
  const turbos = porItem("Turbos");
  const colectas = porItem("Colectas");
  const adicionales = porItem("Adicionales");
  const descuentos = porItem("Descuentos");
  const filasEnvios = (matrizFilas || []).filter(f => f.grupo !== "Extras");
  return {
    total_envios: filasEnvios.reduce((acc, f) => acc + (Number(f.monto) || 0), 0),
    cantidad_envios: filasEnvios.reduce((acc, f) => acc + (Number(f.cantidad) || 0), 0),
    total_turbo: Number(turbos.monto) || 0,
    cantidad_turbo: Number(turbos.cantidad) || 0,
    total_adicional: (Number(adicionales.monto) || 0) + (Number(colectas.monto) || 0),
    cantidad_adicional: (Number(adicionales.cantidad) || 0) + (Number(colectas.cantidad) || 0),
    total_descuento: -(Number(descuentos.monto) || 0),
    cantidad_descuento: Number(descuentos.cantidad) || 0,
  };
}

// ===================== Liquidación Clientes =====================
// Pedido 2026-11-23 (3ra vuelta): primero se elige el Servicio (filtra
// qué clientes aplican, según precios_cliente.tipo_servicio), después
// el Período (semana lunes-domingo para Última Milla, mes calendario
// para Fulfillment) — la grilla muestra TODOS los clientes de ese
// servicio para ese período puntual, con su estado real (sin fila =
// Pendiente, Borrador, Generada, Anulada) y la acción que corresponde.
// Permite navegar a períodos anteriores y anular/regenerar una ya
// generada (ver migración 2026-11-23g_anular_liquidaciones.sql). Ya NO
// depende de liquidaciones_pendientes_clientes() (se arma la lista acá
// mismo comparando clientes-del-servicio vs. liquidaciones-del-período,
// más simple que la detección multi-período de antes).
const stateLiquidacionClientes = { servicio: "ultima_milla", fechaReferencia: null, busqueda: "", filtroEstado: "", filas: [] };
let liquidacionClienteAbriendo = null;

function labelServicio(t){ return t === "fulfillment" ? "Fulfillment" : "Última milla"; }

function sumarDias(fechaStr, n){
  const d = new Date(fechaStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function periodoMes(fechaStr){
  const [y, m] = fechaStr.split("-").map(Number);
  const ultimoDia = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { inicio: `${y}-${String(m).padStart(2, "0")}-01`, fin: `${y}-${String(m).padStart(2, "0")}-${String(ultimoDia).padStart(2, "0")}` };
}
function periodoPara(servicio, fechaReferencia){
  return servicio === "fulfillment"
    ? periodoMes(fechaReferencia)
    : { inicio: lunesDeSemana(fechaReferencia), fin: sumarDias(lunesDeSemana(fechaReferencia), 6) };
}
function periodoActual(){ return periodoPara(stateLiquidacionClientes.servicio, stateLiquidacionClientes.fechaReferencia); }
const NOMBRES_MES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
function labelPeriodoPara(servicio, p){
  if(servicio === "fulfillment"){
    const [y, m] = p.inicio.split("-").map(Number);
    return `${NOMBRES_MES[m - 1]} ${y}`;
  }
  return `${formatearFecha(p.inicio)} a ${formatearFecha(p.fin)}`;
}
function fechaReferenciaDefault(servicio){
  // Default: último período YA CERRADO (semana pasada / mes pasado).
  if(servicio === "fulfillment"){
    const [y, m] = fechaART(0).split("-").map(Number);
    return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
  }
  return sumarDias(lunesDeSemana(fechaART(0)), -7);
}
// Pedido 2026-12-09: el período "en curso" ahora se identifica con la
// MISMA fecha que queda guardada como fecha_inicio en liquidaciones_
// clientes (el lunes de la semana para última milla, el día 1 del mes
// para fulfillment) — así se puede comparar/unir directo contra los
// valores que vienen de la base en repoblarComboPeriodoLiquidacion, sin
// ningún ancla ni aritmética de "retroceder N pasos".
function fechaReferenciaActual(servicio){
  return servicio === "fulfillment" ? periodoMes(fechaART(0)).inicio : lunesDeSemana(fechaART(0));
}

// Pedido 2026-12-09: antes el desplegable siempre mostraba 12 períodos
// hacia atrás calculados en el navegador, sin importar si ese período
// tenía o no alguna liquidación — mostraba semanas/meses viejos y vacíos.
// Ahora se consulta liquidaciones_clientes (cualquier estado) y se listan
// SOLO los períodos que ya tienen al menos una fila, más el período EN
// CURSO (siempre presente, para poder generar la primera liquidación de
// esa semana/mes). Por eso pasa a ser async: hay que esperar la consulta
// antes de poder pintar el <ul>.
async function repoblarComboPeriodoLiquidacion(){
  const wrap = document.getElementById("combo-liquidacion-periodo-wrap");
  const actual = stateLiquidacionClientes.fechaReferencia;
  const enCurso = fechaReferenciaActual(stateLiquidacionClientes.servicio);

  const { data, error } = await sb.from("liquidaciones_clientes")
    .select("fecha_inicio")
    .eq("tipo_servicio", stateLiquidacionClientes.servicio);
  if(error) console.error("Error cargando períodos con liquidación:", error);

  const fechas = new Set((data || []).map(r => r.fecha_inicio));
  fechas.add(enCurso);
  fechas.add(actual); // por si el período seleccionado no tiene filas propias todavía
  const opciones = [...fechas].sort((a, b) => b.localeCompare(a)).map(fecha => {
    const texto = labelPeriodoPara(stateLiquidacionClientes.servicio, periodoPara(stateLiquidacionClientes.servicio, fecha));
    return { valor: fecha, texto: fecha === enCurso ? `${texto} (en curso)` : texto };
  });

  const textoActual = labelPeriodoPara(stateLiquidacionClientes.servicio, periodoPara(stateLiquidacionClientes.servicio, actual));
  wrap.innerHTML = `
    <div class="combo-filtro" id="combo-liquidacion-periodo">
      <button type="button" class="combo-filtro-btn" aria-haspopup="listbox" aria-expanded="false">${textoActual}</button>
      <ul class="combo-filtro-lista" role="listbox" hidden>
        ${opciones.map(o => `<li data-valor="${o.valor}" ${o.valor === actual ? 'aria-selected="true"' : ""}>${o.texto}</li>`).join("")}
      </ul>
    </div>
  `;
  crearComboGenerico("combo-liquidacion-periodo", (valor)=>{
    stateLiquidacionClientes.fechaReferencia = valor;
    buscarLiquidacionClientes();
  });
}

// Pedido 2026-12-09 (revertido el mismo día): un botón "Buscar" explícito
// rompía la navegación -- al volver de "Ver detalle" la grilla se
// repoblaba (ver index.html, "if(v === liquidacion-clientes)") y quedaba
// vacía hasta tocar Buscar otra vez, perdiendo la semana que se estaba
// mirando. Se vuelve a cargar automáticamente al entrar a la pantalla y
// al elegir un período -- el problema real de performance (la consulta
// tardaba varios segundos) se resolvió aparte, en
// 2026-12-09c_perf_liquidacion_clientes.sql (índice + fechas sargables),
// no ocultando la carga detrás de un botón.
async function prepararLiquidacionClientes(){
  if(!stateLiquidacionClientes.fechaReferencia) stateLiquidacionClientes.fechaReferencia = fechaReferenciaDefault(stateLiquidacionClientes.servicio);
  // Pedido 2026-12-09 (perf): repoblarComboPeriodoLiquidacion() y
  // buscarLiquidacionClientes() pegan a tablas distintas y ninguna
  // depende del resultado de la otra (ambas solo necesitan
  // fechaReferencia, ya fijada arriba) -- lanzarlas en paralelo evita que
  // la primera entrada a la pantalla pague 2 ida-y-vueltas de red en
  // serie (era el motivo real de que la 1ra carga tardara ~8s y un
  // cambio de período después, que solo dispara buscarLiquidacionClientes,
  // tardara ~2s).
  await Promise.all([repoblarComboPeriodoLiquidacion(), buscarLiquidacionClientes()]);
}

async function buscarLiquidacionClientes(){
  // Pedido 2026-11-24: feedback visual mientras carga (antes la grilla
  // quedaba igual y parecía que no pasaba nada al cambiar de período).
  document.getElementById("tabla-liquidacion-clientes").innerHTML = `<tr><td colspan="6" class="sin-datos">Cargando…</td></tr>`;

  // Pedido 2026-12-07: las 3 consultas son independientes entre sí (ninguna
  // necesita el resultado de otra) -- antes se esperaba precios_cliente
  // SOLO, y recién después se lanzaban las otras 2 en paralelo, sumando un
  // ida-y-vuelta de red entero. Lanzando las 3 juntas se ahorra esa espera.
  const p = periodoActual();
  const [
    { data: clientesServicio, error: errCli },
    { data: liquidaciones, error: errLiq },
    { data: resumen, error: errResumen },
  ] = await Promise.all([
    sb.from("precios_cliente")
      .select("did_cliente,lightdata_clientes(nombre_fantasia,codigo)")
      .eq("tipo_servicio", stateLiquidacionClientes.servicio)
      .eq("activo", true).is("vigente_hasta", null),
    sb.from("liquidaciones_clientes").select("*").eq("fecha_inicio", p.inicio).eq("fecha_fin", p.fin),
    sb.rpc("resumen_liquidacion_clientes", { p_tipo_servicio: stateLiquidacionClientes.servicio, p_fecha_inicio: p.inicio, p_fecha_fin: p.fin }),
  ]);
  if(errCli){ console.error("Error cargando clientes del servicio:", errCli); return; }
  if(errLiq){ console.error("Error cargando liquidaciones del período:", errLiq); return; }
  if(errResumen){ console.error("Error cargando resumen de liquidación:", errResumen); return; }
  const liquidacionesPorCliente = {};
  (liquidaciones || []).forEach(l => { liquidacionesPorCliente[l.did_cliente] = l; });
  const resumenPorCliente = {};
  (resumen || []).forEach(r => { resumenPorCliente[r.did_cliente] = r; });

  stateLiquidacionClientes.filas = (clientesServicio || [])
    .map(f => {
      const cli = Array.isArray(f.lightdata_clientes) ? f.lightdata_clientes[0] : f.lightdata_clientes;
      const registro = liquidacionesPorCliente[f.did_cliente] || null;
      const r = resumenPorCliente[f.did_cliente];
      const esGenerada = registro && registro.estado === "generada";
      return {
        did_cliente: f.did_cliente,
        // Pedido 2026-11-24: nombre limpio, sin el código adelante
        // (ese prefijo sigue usándose en combos/búsquedas de otras
        // pantallas, acá específicamente no).
        cliente: cli ? (cli.nombre_fantasia || `Cliente ${f.did_cliente}`) : "—",
        cantidadEnvios: esGenerada ? (registro.cantidad_envios + registro.cantidad_turbo) : (r ? r.cantidad_envios : 0),
        monto: esGenerada ? registro.monto_a_pagar : (r ? r.monto_estimado : 0),
        estado: registro ? registro.estado : "pendiente",
        registro,
      };
    })
    // Pedido 2026-11-24: un cliente sin liquidación generada/borrador NI
    // envíos entregados en el período no tiene nada para liquidar —no
    // debe aparecer en la grilla (antes se listaban los ~300 clientes
    // del servicio siempre, la mayoría sin nada que hacer ese período).
    // Bug real 2026-11-27: esta regla aplicaba también a Fulfillment, pero
    // ahí se factura por pallets cargados A MANO (Depósito/Despacho), sin
    // relación con la cantidad de envíos del período — un cliente de
    // Fulfillment recién configurado, con 0 envíos ese mes, desaparecía
    // de la grilla por completo y no había forma de abrirlo para cargar
    // los pallets por primera vez. Fulfillment queda exento de este filtro.
    .filter(f => f.registro || f.cantidadEnvios > 0 || stateLiquidacionClientes.servicio === "fulfillment");
  renderLiquidacionClientes();
}

function labelEstadoLiquidacion(estado){
  if(estado === "borrador") return { texto: "Borrador", clase: "azul" };
  if(estado === "generada") return { texto: "Generada", clase: "verde" };
  if(estado === "anulada") return { texto: "Anulada", clase: "gris" };
  return { texto: "Pendiente", clase: "amarillo" };
}

function renderLiquidacionClientes(){
  const tbody = document.getElementById("tabla-liquidacion-clientes");
  // Pedido 2026-12-30: total de clientes del período en pantalla, sin
  // descontar por búsqueda/filtro -- mismo criterio que Liquidación
  // Repartidores (ver renderLiquidacionRepartidores).
  const totalEl = document.getElementById("total-liquidacion-clientes");
  const total = stateLiquidacionClientes.filas.length;
  totalEl.textContent = total ? `${total} cliente${total === 1 ? "" : "s"}` : "";
  const busqueda = stateLiquidacionClientes.busqueda || "";
  const filas = stateLiquidacionClientes.filas.filter(f => {
    if(busqueda && !f.cliente.toLowerCase().includes(busqueda)) return false;
    if(stateLiquidacionClientes.filtroEstado && f.estado !== stateLiquidacionClientes.filtroEstado) return false;
    return true;
  });
  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="6" class="sin-datos">${stateLiquidacionClientes.filas.length ? "Sin resultados para la búsqueda/filtro." : "Sin clientes configurados con este tipo de servicio (ver Precios por Cliente en Configuración)."}</td></tr>`;
    return;
  }
  tbody.innerHTML = filas.map(f => {
    const estado = labelEstadoLiquidacion(f.estado);
    const acciones = f.estado === "generada"
      ? `
        <button type="button" class="btn-icono-chico" data-did="${f.did_cliente}" data-accion="ver" title="Ver"><i data-lucide="eye"></i></button>
        <button type="button" class="btn-icono-chico borrar" data-did="${f.did_cliente}" data-accion="anular" title="Anular"><i data-lucide="ban"></i></button>
      `
      : `
        <button type="button" class="btn-icono-chico editar" data-did="${f.did_cliente}" data-accion="editar" title="Editar"><i data-lucide="pencil"></i></button>
        <button type="button" class="btn-icono-chico" data-did="${f.did_cliente}" data-accion="liquidar" title="Liquidar"><i data-lucide="check-check"></i></button>
      `;
    // Pedido 2026-12-09: el ícono de historial solo tiene sentido si ya
    // existe una fila en liquidaciones_clientes (si está "Pendiente" no
    // hubo ningún cambio de estado todavía que mostrar).
    const historial = f.registro
      ? `<button type="button" class="btn-icono-chico" data-id="${f.registro.id}" data-accion="historial" title="Ver historial"><i data-lucide="history"></i></button>`
      : "";
    return `
      <tr>
        <td>${tituloTexto(f.cliente)}</td>
        <td>${f.cantidadEnvios}</td>
        <td>${formatearMoneda(f.monto)}</td>
        <td><span class="badge-zona-detalle ${estado.clase}">${estado.texto}</span></td>
        <td>${f.registro && f.registro.estado_actualizado_en ? formatearFechaHora(f.registro.estado_actualizado_en) : "—"}</td>
        <td class="col-opciones"><span class="opciones-fila">${acciones}${historial}</span></td>
      </tr>
    `;
  }).join("");
  lucide.createIcons();
}

async function abrirHistorialLiquidacion(liquidacionClienteId){
  const tbody = document.getElementById("tabla-historial-liquidacion");
  tbody.innerHTML = `<tr><td colspan="3" class="sin-datos">Cargando…</td></tr>`;
  document.getElementById("modal-historial-liquidacion").hidden = false;
  const { data, error } = await sb.from("liquidaciones_clientes_historial_estado")
    .select("estado_anterior,estado_nuevo,cambiado_en")
    .eq("liquidacion_cliente_id", liquidacionClienteId)
    .order("cambiado_en");
  if(error){ console.error("Error cargando historial de la liquidación:", error); tbody.innerHTML = `<tr><td colspan="3" class="sin-datos">No se pudo cargar el historial.</td></tr>`; return; }
  if(!data || !data.length){ tbody.innerHTML = `<tr><td colspan="3" class="sin-datos">Sin movimientos registrados.</td></tr>`; return; }
  tbody.innerHTML = data.map(h => `
    <tr>
      <td>${formatearFechaHora(h.cambiado_en)}</td>
      <td>${h.estado_anterior ? labelEstadoLiquidacion(h.estado_anterior).texto : "—"}</td>
      <td>${labelEstadoLiquidacion(h.estado_nuevo).texto}</td>
    </tr>
  `).join("");
}
document.getElementById("modal-historial-liquidacion-cerrar").addEventListener("click", ()=>{
  document.getElementById("modal-historial-liquidacion").hidden = true;
});

crearComboGenerico("combo-liquidacion-servicio", (valor)=>{
  stateLiquidacionClientes.servicio = valor;
  stateLiquidacionClientes.fechaReferencia = null; // recalcula el default para el nuevo servicio
  prepararLiquidacionClientes();
});
crearPopoverGenerico("popover-filtros-liquidacion-clientes");
crearComboGenerico("combo-estado-liquidacion-clientes", (valor)=>{
  stateLiquidacionClientes.filtroEstado = valor;
  renderLiquidacionClientes();
});
document.getElementById("buscar-liquidacion-clientes").addEventListener("input", (e)=>{
  stateLiquidacionClientes.busqueda = e.target.value.toLowerCase();
  renderLiquidacionClientes();
});
// Acceso directo a Extras (pedido 2026-11-24) — la pantalla de Extras
// sigue siendo su propia vista (separada por permisos, ver
// VISTAS_DISPONIBLES), este botón es solo un atajo de navegación (ya no
// tiene entrada propia en el sidebar).
document.getElementById("btn-ir-extras-liquidacion-clientes").addEventListener("click", ()=> navegarA("extras-liquidacion-clientes"));
document.getElementById("btn-ir-extras-liquidacion-repartidores").addEventListener("click", ()=> navegarA("extras-liquidacion-repartidores"));

document.getElementById("tabla-liquidacion-clientes").addEventListener("click", async (e)=>{
  const btn = e.target.closest("[data-accion]");
  if(!btn) return;
  const accion = btn.dataset.accion;
  if(accion === "historial"){ abrirHistorialLiquidacion(Number(btn.dataset.id)); return; }
  const did = Number(btn.dataset.did);
  const fila = stateLiquidacionClientes.filas.find(f => f.did_cliente === did);
  if(!fila) return;
  const p = periodoActual();

  if(accion === "anular"){
    if(!(await mostrarConfirmacion("¿Anular esta liquidación? Vas a poder volver a generarla para este mismo período."))) return;
    const { error } = await sb.from("liquidaciones_clientes").update({ estado: "anulada" }).eq("id", fila.registro.id);
    if(error){ console.error(error); await mostrarAviso("No se pudo anular."); return; }
    buscarLiquidacionClientes();
    return;
  }

  const periodo = {
    did_cliente: did, cliente: fila.cliente, tipo_servicio: stateLiquidacionClientes.servicio,
    fecha_inicio: p.inicio, fecha_fin: p.fin,
    registroExistente: fila.registro, soloLectura: accion === "ver",
  };

  if(accion === "liquidar"){
    // Acción rápida desde la grilla, sin abrir la pantalla completa —
    // para Fulfillment hace falta la cantidad de pallets ya cargada
    // (Editar/Guardar borrador primero), no se puede inventar un 0.
    if(periodo.tipo_servicio === "fulfillment" && (!fila.registro || fila.registro.cantidad_pallets == null)){
      await mostrarAviso("Para Fulfillment hay que cargar la cantidad de pallets antes de liquidar — abrí \"Editar\" primero.");
      return;
    }
    if(!(await mostrarConfirmacion("¿Confirmar esta liquidación? No se puede deshacer."))) return;
    // Pedido 2026-12-07: generar ya NO trae resumen/precios/detalle acá
    // para después volver a subirlos -- una sola función en la base hace
    // todo el cálculo y el congelado en una transacción (antes, un cliente
    // grande como Mix Store tardaba 8+ segundos solo trayendo el detalle
    // paginado; ahora es una sola ida y vuelta).
    const ok = await generarLiquidacionClienteRapido(fila, periodo.tipo_servicio, p);
    if(!ok){ await mostrarAviso("No se pudo generar la liquidación."); return; }
    buscarLiquidacionClientes();
    return;
  }

  await abrirPantallaLiquidacionCliente(periodo);
});

// ===================== Masivo: liquidar todos + PDF de todos (mismo
// patrón que Liquidación Repartidores, pedido 2026-12-28) =====================

// Misma lógica que la acción rápida "Liquidar" de la grilla (ver arriba),
// factorizada para poder llamarla fila por fila desde el masivo.
async function generarLiquidacionClienteRapido(fila, servicio, p){
  if(servicio === "fulfillment" && (!fila.registro || fila.registro.cantidad_pallets == null)) return false;
  const pallets = servicio === "fulfillment" ? fila.registro.cantidad_pallets : null;
  const cantidadCorreo = (fila.registro && fila.registro.cantidad_despacho_correo) || 0;
  const { error } = await sb.rpc("generar_liquidacion_cliente", {
    p_did_cliente: fila.did_cliente, p_tipo_servicio: servicio,
    p_fecha_inicio: p.inicio, p_fecha_fin: p.fin,
    p_pallets: pallets || 0, p_cantidad_correo: cantidadCorreo,
  });
  if(error){ console.error("Error generando la liquidación:", error); return false; }
  return true;
}

document.getElementById("btn-liquidar-masivo-clientes").addEventListener("click", async ()=>{
  const pendientes = stateLiquidacionClientes.filas.filter(f => f.estado !== "generada");
  if(!pendientes.length){ await mostrarAviso("No hay clientes pendientes de liquidar en este período."); return; }
  if(!(await mostrarConfirmacion(`¿Confirmar la liquidación de los ${pendientes.length} clientes pendientes de este período? No se puede deshacer.`))) return;
  const btn = document.getElementById("btn-liquidar-masivo-clientes");
  btn.disabled = true;
  const p = periodoActual();
  const servicio = stateLiquidacionClientes.servicio;
  try {
    let ok = 0, saltadosFulfillment = 0;
    for(const fila of pendientes){
      if(servicio === "fulfillment" && (!fila.registro || fila.registro.cantidad_pallets == null)){ saltadosFulfillment++; continue; }
      if(await generarLiquidacionClienteRapido(fila, servicio, p)) ok++;
    }
    await buscarLiquidacionClientes();
    let mensaje = `Liquidados ${ok} de ${pendientes.length} clientes.`;
    if(saltadosFulfillment) mensaje += ` ${saltadosFulfillment} de Fulfillment sin pallets cargados (abrí "Editar" primero para cargarlos).`;
    await mostrarAviso(mensaje);
  } catch(err){
    console.error("Error en la liquidación masiva:", err);
    await mostrarAviso("No se pudo completar la liquidación masiva. Revisá la consola para más detalle.");
  } finally {
    btn.disabled = false;
  }
});

// Trae del snapshot congelado (si ya está generada) o calcula en vivo (resto
// de estados) -- misma lógica que usan la pantalla de detalle
// (abrirOGenerarPdf) y el masivo, unificada acá para no repetirla.
async function obtenerDatosPdfCliente(fila, servicio, p){
  const filasExtras = await cargarExtrasPorDiaLiquidacion(fila.did_cliente, p.inicio, p.fin);
  const reg = fila.registro;

  if(reg && reg.estado === "generada"){
    const [{ data: filasResumen, error: e1 }, { data: filasDetalle, error: e2 }] = await Promise.all([
      sb.from("liquidacion_cliente_detalle").select("grupo,item,cantidad,precio,monto,orden").eq("liquidacion_cliente_id", reg.id).order("orden"),
      selectTodasLasFilas(() => sb.from("liquidacion_cliente_detalle_envio")
        .select("tipo,fecha,cuenta,direccion,localidad,zona,tamano,monto,id_venta,id_interno,tamano_real")
        .eq("liquidacion_cliente_id", reg.id).order("id")),
    ]);
    if(e1 || e2) throw e1 || e2;
    return {
      filasResumen: filasResumen || [], filasDetalle: filasDetalle || [], filasExtras,
      totalPaquetes: (reg.cantidad_envios || 0) + (reg.cantidad_turbo || 0), montoAPagar: reg.monto_a_pagar,
    };
  }

  const [{ data: filasResumenBase, error: e1 }, { data: filasDetalle, error: e2 }] = await Promise.all([
    sb.rpc("resumen_matriz_liquidacion_cliente", { p_did_cliente: fila.did_cliente, p_fecha_inicio: p.inicio, p_fecha_fin: p.fin }),
    sb.rpc("detalle_liquidacion_cliente_json", { p_did_cliente: fila.did_cliente, p_fecha_inicio: p.inicio, p_fecha_fin: p.fin }),
  ]);
  if(e1 || e2) throw e1 || e2;
  const base = filasResumenBase || [];
  const t = totalesDesdeMatriz(base);
  const totalPaquetes = base.filter(f => f.grupo !== "Extras").reduce((acc, f) => acc + (Number(f.cantidad) || 0), 0)
    + (base.find(f => f.item === "Turbos")?.cantidad || 0);

  if(servicio !== "fulfillment"){
    const montoAPagar = base.reduce((acc, f) => acc + (Number(f.monto) || 0), 0);
    return { filasResumen: base, filasDetalle: filasDetalle || [], filasExtras, totalPaquetes, montoAPagar };
  }

  // Pedido 2026-11-24 (ver abrirOGenerarPdf): Almacenamiento/Despacho de
  // Fulfillment no vienen del RPC -- pallets/correo se cargan a mano
  // (registroExistente, si ya hay un borrador) y los precios salen de
  // Precios por Cliente, siempre vigentes.
  const pallets = (reg && reg.cantidad_pallets) || 0;
  const cantidadCorreo = (reg && reg.cantidad_despacho_correo) || 0;
  const { data: precioData } = await sb.from("precios_cliente")
    .select("precio_despacho_envio,precio_deposito_pallet")
    .eq("did_cliente", fila.did_cliente).eq("activo", true).is("vigente_hasta", null).maybeSingle();
  const precioDespacho = precioData?.precio_despacho_envio || 0;
  const precioDeposito = precioData?.precio_deposito_pallet || 0;
  const cantidadDespachoUltimaMilla = (t.cantidad_envios || 0) + (t.cantidad_turbo || 0);
  const montoDeposito = pallets * precioDeposito;
  const montoDespachoUltimaMilla = cantidadDespachoUltimaMilla * precioDespacho;
  const montoDespachoCorreo = cantidadCorreo * precioDespacho;
  const filasResumen = [
    ...base,
    { grupo: "Fulfillment", item: "Almacenamiento (pallets)", cantidad: pallets, precio: precioDeposito, monto: montoDeposito, orden: 500 },
    { grupo: "Fulfillment", item: "Armado (Última Milla)", cantidad: cantidadDespachoUltimaMilla, precio: precioDespacho, monto: montoDespachoUltimaMilla, orden: 501 },
    { grupo: "Fulfillment", item: "Armado (Correo)", cantidad: cantidadCorreo, precio: precioDespacho, monto: montoDespachoCorreo, orden: 502 },
  ];
  const montoAPagar = base.reduce((acc, f) => acc + (Number(f.monto) || 0), 0) + montoDeposito + montoDespachoUltimaMilla + montoDespachoCorreo;
  return { filasResumen, filasDetalle: filasDetalle || [], filasExtras, totalPaquetes, montoAPagar };
}

// Masivo: descarga un .zip con UN PDF POR CLIENTE -- mismo motivo que
// Liquidación Repartidores: cada comprobante se manda a un cliente distinto,
// un PDF combinado no sirve. Datos de todos los clientes en paralelo (de a
// 6 a la vez), armado de cada PDF cediendo el hilo entre uno y otro para que
// la pestaña no se congele con muchos clientes en el período.
async function generarPdfMasivoClientes(filas, servicio, p, onProgresoDatos, onProgresoPdf){
  let traidos = 0;
  const datosPorFila = await mapConLimite(filas, 6, async (fila)=>{
    try { return { fila, datos: await obtenerDatosPdfCliente(fila, servicio, p) }; }
    catch(err){ console.error(`Error trayendo datos de liquidación de ${fila.cliente}:`, err); return { fila, datos: null }; }
    finally { traidos++; if(onProgresoDatos) onProgresoDatos(traidos, filas.length); }
  });

  const zip = new JSZip();
  const vistos = new Set();
  let hechos = 0;
  for(const { fila, datos } of datosPorFila){
    hechos++;
    if(onProgresoPdf) onProgresoPdf(hechos, datosPorFila.length);
    if(!datos) continue;
    const doc = await generarPdfLiquidacion({
      cliente: fila.cliente, servicio, fechaInicio: p.inicio, fechaFin: p.fin,
      filasResumen: datos.filasResumen, filasDetalle: datos.filasDetalle, filasExtras: datos.filasExtras,
      totalPaquetes: datos.totalPaquetes, montoAPagar: datos.montoAPagar, accion: "doc",
    });
    let nombreArchivo = `Liquidacion ${tituloTexto(fila.cliente) || fila.did_cliente} ${p.inicio} a ${p.fin}.pdf`;
    if(vistos.has(nombreArchivo)){
      nombreArchivo = `Liquidacion ${tituloTexto(fila.cliente) || fila.did_cliente} (${fila.did_cliente}) ${p.inicio} a ${p.fin}.pdf`;
    }
    vistos.add(nombreArchivo);
    zip.file(nombreArchivo, doc.output("blob"));
    await new Promise(r => setTimeout(r, 0));
  }
  const zipBlob = await zip.generateAsync({ type: "blob", compression: "STORE" });
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Liquidaciones Clientes ${p.inicio} a ${p.fin}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

document.getElementById("btn-pdf-masivo-clientes").addEventListener("click", async ()=>{
  if(!stateLiquidacionClientes.filas.length){ await mostrarAviso("No hay clientes listados en este período."); return; }
  if(typeof JSZip === "undefined"){ await mostrarAviso("No se pudo cargar la librería para armar el .zip. Probá recargar la página."); return; }
  const btn = document.getElementById("btn-pdf-masivo-clientes");
  const modal = document.getElementById("modal-progreso-pdf-clientes");
  const texto = document.getElementById("modal-progreso-pdf-clientes-texto");
  const fill = document.getElementById("modal-progreso-pdf-clientes-fill");
  const total = stateLiquidacionClientes.filas.length;
  const actualizar = (etapa, hecho, totalEtapa)=>{
    texto.textContent = `${etapa} ${hecho}/${totalEtapa}…`;
    const base = etapa === "Buscando datos" ? 0 : 50;
    fill.style.width = `${base + Math.round((hecho / totalEtapa) * 50)}%`;
  };
  btn.disabled = true;
  fill.style.width = "0%";
  modal.hidden = false;
  try {
    await generarPdfMasivoClientes(stateLiquidacionClientes.filas, stateLiquidacionClientes.servicio, periodoActual(),
      (hecho, totalEtapa)=>actualizar("Buscando datos", hecho, totalEtapa || total),
      (hecho, totalEtapa)=>actualizar("Generando PDF", hecho, totalEtapa || total),
    );
  } catch(err){
    console.error("Error generando los PDF masivos:", err);
    await mostrarAviso("No se pudieron generar los PDF. Revisá la consola para más detalle.");
  } finally {
    btn.disabled = false;
    modal.hidden = true;
  }
});

let vistaLiqClienteMontada = false;
let estadoDetalleLiqCliente = null;

// Monta el esqueleto compartido (header unificado + tarjetas + detalle
// paginado, ver js/ui/liquidacion-vista.js) UNA SOLA VEZ — con acciones
// de guardar/confirmar, a diferencia de Mis Liquidaciones.
async function asegurarVistaLiqClienteMontada(){
  if(vistaLiqClienteMontada) return;
  vistaLiqClienteMontada = true;
  await abmCordones.cargar();
  estadoDetalleLiqCliente = montarVistaLiquidacion("vista-detalle-liquidacion-cliente", "liq-cliente", {
    conAcciones: true,
    zonas: abmCordones.obtenerActivosConId().map(c => c.texto),
  });
  estadoDetalleLiqCliente.onEditar = abrirModalCorregirEnvio;
  document.getElementById("liq-cliente-btn-pdf-descargar").addEventListener("click", ()=> abrirOGenerarPdf("descargar"));
  document.getElementById("liq-cliente-btn-guardar-borrador").addEventListener("click", async ()=>{
    const btn = document.getElementById("liq-cliente-btn-guardar-borrador");
    btn.disabled = true;
    const ok = await guardarLiquidacionCliente("borrador");
    btn.disabled = false;
    if(ok){
      await mostrarAviso("Borrador guardado — podés continuarlo después.");
      navegarA("liquidacion-clientes");
      buscarLiquidacionClientes();
    }
  });
  document.getElementById("liq-cliente-btn-confirmar").addEventListener("click", async ()=>{
    if(!(await mostrarConfirmacion("¿Confirmar esta liquidación? No se puede deshacer."))) return;
    const periodo = liquidacionClienteAbriendo;
    if(!periodo) return;
    const btn = document.getElementById("liq-cliente-btn-confirmar");
    btn.disabled = true;
    // Pedido 2026-12-07: mismo RPC atómico que la acción rápida "Liquidar"
    // de la grilla (ver más arriba) -- una sola ida y vuelta, sin traer el
    // detalle para volver a subirlo.
    const { error } = await sb.rpc("generar_liquidacion_cliente", {
      p_did_cliente: periodo.did_cliente, p_tipo_servicio: periodo.tipo_servicio,
      p_fecha_inicio: periodo.fecha_inicio, p_fecha_fin: periodo.fecha_fin,
      p_pallets: periodo.pallets || 0, p_cantidad_correo: periodo.cantidadCorreo || 0,
    });
    btn.disabled = false;
    if(error){ console.error("Error generando la liquidación:", error); await mostrarAviso("No se pudo generar la liquidación."); return; }
    navegarA("liquidacion-clientes");
    buscarLiquidacionClientes();
  });
}

async function abrirOGenerarPdf(accion){
  const periodo = liquidacionClienteAbriendo;
  if(!periodo) return;
  if(periodo.cargaInicial) await periodo.cargaInicial;
  if(!periodo.matrizFilas) return;
  const filasExtras = await cargarExtrasPorDiaLiquidacion(periodo.did_cliente, periodo.fecha_inicio, periodo.fecha_fin);
  // Bug real 2026-12-13: el panel "Servicio de Fulfillment" (Almacenamiento/
  // Armado Última Milla/Armado Correo, ver renderResumenMatrizLiquidacion)
  // se arma 100% en pantalla porque sus cantidades no salen de
  // resumen_matriz_liquidacion_cliente() (pallets y envíos por Correo se
  // cargan a mano, no de Lightdata) -- nunca llegaba al PDF, que solo
  // recibía periodo.matrizFilas. Se arman acá las mismas 3 filas, con la
  // misma cuenta que usa la pantalla, como un grupo "Fulfillment" más
  // dentro del resumen que recibe el PDF.
  let filasResumen = periodo.matrizFilas;
  if(periodo.tipo_servicio === "fulfillment"){
    const t = totalesDesdeMatriz(periodo.matrizFilas);
    const precioDespacho = periodo.precioDespacho || 0;
    const precioDeposito = periodo.precioDeposito || 0;
    const cantidadDespachoUltimaMilla = (t.cantidad_envios || 0) + (t.cantidad_turbo || 0);
    const cantidadCorreo = periodo.cantidadCorreo || 0;
    const pallets = periodo.pallets || 0;
    filasResumen = [
      ...periodo.matrizFilas,
      { grupo: "Fulfillment", item: "Almacenamiento (pallets)", cantidad: pallets, precio: precioDeposito, monto: pallets * precioDeposito, orden: 500 },
      { grupo: "Fulfillment", item: "Armado (Última Milla)", cantidad: cantidadDespachoUltimaMilla, precio: precioDespacho, monto: cantidadDespachoUltimaMilla * precioDespacho, orden: 501 },
      { grupo: "Fulfillment", item: "Armado (Correo)", cantidad: cantidadCorreo, precio: precioDespacho, monto: cantidadCorreo * precioDespacho, orden: 502 },
    ];
  }
  await generarPdfLiquidacion({
    cliente: periodo.cliente, servicio: periodo.tipo_servicio,
    fechaInicio: periodo.fecha_inicio, fechaFin: periodo.fecha_fin,
    filasResumen, filasDetalle: periodo.detalleFilas || [], filasExtras,
    totalPaquetes: document.getElementById("liq-cliente-total-paquetes").textContent,
    montoAPagar: periodo.montoTotalCalculado, accion,
  });
}

async function abrirPantallaLiquidacionCliente(periodo){
  await asegurarVistaLiqClienteMontada();
  liquidacionClienteAbriendo = periodo;
  navegarA("detalle-liquidacion-cliente");
  document.getElementById("liq-cliente-nombre").textContent = tituloTexto(periodo.cliente);
  document.getElementById("liq-cliente-chip-servicio").textContent = labelServicio(periodo.tipo_servicio);
  document.getElementById("liq-cliente-chip-tipo").textContent = `Liquidación ${periodo.tipo_servicio === "fulfillment" ? "Mensual" : "Semanal"}`;
  document.getElementById("liq-cliente-fecha-inicio").textContent = formatearFecha(periodo.fecha_inicio);
  document.getElementById("liq-cliente-fecha-fin").textContent = formatearFecha(periodo.fecha_fin);
  document.getElementById("liq-cliente-estado").textContent = "";
  // Pedido 2026-11-27: "Guardar borrador" solo tiene algo real para
  // persistir en Fulfillment (pallets/precio despacho/precio depósito,
  // los únicos campos editables de esta pantalla) -- en Última milla no
  // hay nada editable acá (las correcciones de Cordón/Tamaño ya se
  // guardan solas, al toque, vía corregir_cordon_tamano_envio) y el
  // snapshot de totales que guardaría tampoco se vuelve a leer al
  // reabrir (el monto siempre se recalcula en vivo salvo que ya esté
  // "Generada"), así que el botón quedaba sin ningún efecto real más
  // que cambiar la etiqueta de la fila en la grilla.
  document.getElementById("liq-cliente-btn-guardar-borrador").hidden =
    !!periodo.soloLectura || periodo.tipo_servicio !== "fulfillment";
  document.getElementById("liq-cliente-btn-confirmar").hidden = !!periodo.soloLectura;
  // Corrección de Cordón/Tamaño por envío: solo con el período todavía
  // pendiente/borrador, nunca sobre una liquidación ya "generada" (eso ya
  // es un monto congelado -- ver nota en renderResumenMatrizLiquidacion).
  estadoDetalleLiqCliente.soloLectura = !!periodo.soloLectura;
  // Pedido 2026-12-07 (seguimiento): togglear esto acá, no solo dentro de
  // renderDetalle() -- si se espera a que termine de cargar el detalle
  // itemizado (puede tardar con miles de filas) para recién ahí ocultar/
  // mostrar la columna, queda un parpadeo con el estado del período
  // anterior hasta que la carga termina.
  const thOpciones = document.getElementById("liq-cliente-th-opciones");
  if(thOpciones) thOpciones.hidden = !(estadoDetalleLiqCliente.conEdicion && !estadoDetalleLiqCliente.soloLectura);
  // Pedido 2026-12-07 (seguimiento): esta pantalla es compartida entre
  // períodos -- sin esto, mientras cargan los datos del período nuevo
  // (puede tardar con miles de filas) quedan a la vista las tarjetas/filas
  // del período anterior, incluida su columna de edición, hasta que el
  // fetch termina y recién ahí las reemplaza.
  document.getElementById("liq-cliente-tarjetas").innerHTML = "";
  document.getElementById("liq-cliente-tabla-detalle").innerHTML = `<tr><td colspan="11" class="sin-datos">Cargando…</td></tr>`;

  const reg = periodo.registroExistente;
  periodo.pallets = reg ? (reg.cantidad_pallets || 0) : 0;
  // Pedido 2026-11-27: Precio ya NO es editable por liquidación -- sale
  // siempre de Precios por Cliente (periodo.precioDespachoConfigurado/
  // precioDepositoConfigurado, ver cargarConfigPreciosLiquidacion()).
  // cantidadCorreo: envíos despachados por Correo en el período -- no
  // viene de Lightdata (que solo reporta ML), se carga a mano.
  periodo.cantidadCorreo = reg ? (reg.cantidad_despacho_correo || 0) : 0;

  // Bug real 2026-11-24: cargarConfigPreciosLiquidacion() (precios de
  // Fulfillment) y cargarResumenMatrizLiquidacion() (filas) corren en
  // paralelo — un render final (después de que las 2 terminaron) evita
  // que uno pinte antes de que el otro esté listo, sin importar el orden
  // en que resuelvan.
  // Bug real 2026-12-13: el resumen (12 filas) y el detalle itemizado
  // (miles de filas en clientes grandes, ej. Mix Store) corren en paralelo
  // pero NO tardan lo mismo -- si se pide el PDF (abrirOGenerarPdf) antes
  // de que el detalle termine, periodo.detalleFilas todavía es undefined y
  // "Envíos por día" sale en cero aunque el resumen ya tenga datos
  // correctos. Guardar la promesa acá para que abrirOGenerarPdf pueda
  // esperarla, sin importar cuándo se apriete "Descargar".
  periodo.cargaInicial = Promise.all([cargarConfigPreciosLiquidacion(), cargarResumenMatrizLiquidacion(), cargarDetalleItemizadoLiquidacion()]);
  await periodo.cargaInicial;
  renderResumenMatrizLiquidacion();
}

async function cargarDetalleItemizadoLiquidacion(){
  const periodo = liquidacionClienteAbriendo;
  const reg = periodo.registroExistente;
  // Pedido 2026-12-07 (seguimiento): mismo congelado que
  // cargarResumenMatrizLiquidacion -- SOLO una "generada" lee el detalle
  // itemizado congelado (liquidacion_cliente_detalle_envio); cualquier
  // otro estado (borrador/pendiente/anulada) sigue en vivo.
  if(reg && reg.estado === "generada"){
    // Bug real 2026-11-26 (seguimiento 2026-12-07): mismo corte en 1000
    // filas de PostgREST, ahora acá -- Mix Store solo tiene +5000.
    const { data, error } = await selectTodasLasFilas(() => sb.from("liquidacion_cliente_detalle_envio")
      .select("tipo,fecha,cuenta,direccion,localidad,zona,tamano,monto,id_venta,id_interno,tamano_real")
      .eq("liquidacion_cliente_id", reg.id)
      .order("id"));
    if(error){ console.error("Error cargando el detalle itemizado congelado:", error); periodo.detalleFilas = []; }
    else periodo.detalleFilas = data || [];
    cargarFilasDetalle("liq-cliente", estadoDetalleLiqCliente, periodo.detalleFilas);
    return;
  }
  // Pedido 2026-12-09 (perf): detalle_liquidacion_cliente() devuelve
  // miles de filas (Mix Store ~4000) -- rpcTodasLasFilas la paginaba de a
  // 1000 con sb.rpc(...).range(), pero cada página hace que PostgREST
  // vuelva a ejecutar la función ENTERA desde cero (no hay forma de
  // materializar parcialmente un UNION ALL + ORDER BY) antes de
  // recortarla -- 4-5 vueltas de red pagando el costo completo cada vez,
  // de ahí los ~5s reales. detalle_liquidacion_cliente_json() (ver
  // 2026-12-09d_detalle_liquidacion_cliente_json.sql) agrega el resultado
  // en un único jsonb -- PostgREST ya no trunca por cantidad de filas
  // porque la respuesta es 1 sola fila, así que alcanza con 1 llamada.
  const { data: json, error } = await sb.rpc("detalle_liquidacion_cliente_json", {
    p_did_cliente: periodo.did_cliente, p_fecha_inicio: periodo.fecha_inicio, p_fecha_fin: periodo.fecha_fin,
  });
  if(error){ console.error("Error cargando detalle de liquidación:", error); periodo.detalleFilas = []; }
  else periodo.detalleFilas = json || [];
  cargarFilasDetalle("liq-cliente", estadoDetalleLiqCliente, periodo.detalleFilas);
}

// Pedido 2026-11-27: corrección manual de Cordón/Tamaño de un envío
// puntual -- mitigación para envíos que llegan de Lightdata sin
// localidad/CP (no hay con qué cruzar un cordón automáticamente, ver
// fn_resolver_cordon_envio en 2026-11-23_mapeo_localidad_cordon.sql) o que
// simplemente quedaron mal clasificados. Vía RPC (corregir_cordon_tamano_
// envio, scripts/migraciones/2026-11-27_liquidacion_sin_cordon_editable.sql)
// -- `envios` sigue de solo lectura para el navegador fuera de esto.
async function abrirModalCorregirEnvio(fila){
  const periodo = liquidacionClienteAbriendo;
  if(!periodo || periodo.soloLectura) return;
  const cordonActual = abmCordones.obtenerActivosConId().find(c => c.texto === fila.zona);
  abrirModalAbm("Corregir envío", [
    { clave: "cordon_id", label: "Cordón", tipo: "select", opciones: abmCordones.obtenerActivosConId() },
    { clave: "tamano", label: "Tamaño", tipo: "select", opciones: ["Pequeño", "Mediano", "Grande"] },
  ], {
    cordon_id: cordonActual ? cordonActual.valor : "",
    tamano: fila.tamano_real || "",
  }, async (vals)=>{
    const { error } = await sb.rpc("corregir_cordon_tamano_envio", {
      p_id_interno: fila.id_interno,
      p_cordon_id: vals.cordon_id ? Number(vals.cordon_id) : null,
      p_tamano: vals.tamano || null,
    });
    if(error){ console.error("Error corrigiendo envío:", error); await mostrarAviso("No se pudo corregir el envío."); return false; }
    // Mismo Promise.all que el resto de la pantalla (ver nota en
    // abrirPantallaLiquidacionCliente): refresca tarjetas + total + detalle
    // de una, sin recargar la página.
    await Promise.all([cargarResumenMatrizLiquidacion(), cargarDetalleItemizadoLiquidacion()]);
  });
  // Pedido 2026-11-27 (seguimiento): el modal no traía ningún dato para
  // identificar DE QUÉ envío se trataba -- se agrega un bloque de solo
  // lectura (dirección/localidad/fecha/cuenta/ID venta) arriba de los
  // combos. abrirModalAbm no tiene un tipo de campo "solo texto", así que
  // se inserta a mano en el contenedor que acaba de armar, en vez de
  // tocar ese componente compartido para un caso de uso tan puntual.
  const cont = document.getElementById("modal-abm-campos");
  cont.insertAdjacentHTML("afterbegin", `
    <div class="campo-span-completo" style="margin-bottom:14px; padding:10px 12px; background:var(--fondo); border-radius:8px; font-size:13px; line-height:1.5;">
      <div><strong>${tituloTexto(fila.direccion) || "Sin dirección"}</strong>${fila.localidad ? ` · ${tituloTexto(fila.localidad)}` : ""}</div>
      <div class="texto-muted">${formatearFecha(fila.fecha)} · ${fila.cuenta || "—"}${fila.id_venta ? ` · ID Venta ${fila.id_venta}` : ""}</div>
    </div>
  `);
}

async function cargarResumenMatrizLiquidacion(){
  const periodo = liquidacionClienteAbriendo;
  const reg = periodo.registroExistente;
  // Pedido 2026-12-07 (corregido): SOLO una liquidación "generada" (la que
  // realmente cuenta) tiene su desglose CONGELADO -- nunca más se
  // recalcula en vivo, ni siquiera si cambió el precio del cliente después
  // (ver guardarTotalesLiquidacionCliente). Una "anulada" vuelve a
  // calcularse EN VIVO (con el precio de hoy) al verla, igual que un
  // borrador/pendiente -- si se la vuelve a generar, usa el precio vigente
  // en ese momento, no el que tenía cuando se generó por primera vez.
  if(reg && reg.estado === "generada"){
    const { data, error } = await sb.from("liquidacion_cliente_detalle")
      .select("grupo,item,cantidad,precio,monto,orden")
      .eq("liquidacion_cliente_id", reg.id)
      .order("orden");
    if(error){ console.error("Error cargando el detalle congelado de la liquidación:", error); return; }
    periodo.matrizFilas = data || [];
    renderResumenMatrizLiquidacion();
    return;
  }
  const { data, error } = await sb.rpc("resumen_matriz_liquidacion_cliente", {
    p_did_cliente: periodo.did_cliente, p_fecha_inicio: periodo.fecha_inicio, p_fecha_fin: periodo.fecha_fin,
  });
  if(error){ console.error("Error cargando resumen de liquidación:", error); return; }
  periodo.matrizFilas = data || [];
  renderResumenMatrizLiquidacion();
}

// Pedido 2026-11-24: Almacenamiento/Despacho de Fulfillment se arman acá
// (no vienen del RPC) porque sus Cantidades varían cada mes (pallets,
// envíos despachados por Correo) y no se pueden calcular solas.
// Pedido 2026-11-27 (seguimiento): el Precio deja de ser editable por
// liquidación -- sale siempre de Precios por Cliente. "Despacho Unitario"
// se separa en 2 filas: "Armado (Última Milla)" (cantidad automática,
// sale de los envíos/turbo del período, igual que antes) y "Armado
// (Correo)" (cantidad editable a mano -- Lightdata hoy no informa envíos
// por Correo, así que no hay de dónde calcularla sola).
// Rediseño 2026-11-25: las tarjetas de zona/extras las pinta el módulo
// compartido (renderResumenLiquidacion); acá se arma el panel de
// Fulfillment con el mismo estilo (clase .tabla-tarjeta-resumen sin
// modificador propio, mismo encabezado Concepto/Cantidad/Precio/Total
// que las tarjetas de zona) — vive siempre, tenga o no cordones
// configurados.
function renderResumenMatrizLiquidacion(){
  const periodo = liquidacionClienteAbriendo;
  if(!periodo || !periodo.matrizFilas) return;
  // `t` se deriva SIEMPRE de las mismas filas que ya se ven en las
  // tarjetas (totalesDesdeMatriz) — nunca de una consulta aparte, para
  // que no puedan divergir (ver nota arriba de totalesDesdeMatriz()).
  const t = totalesDesdeMatriz(periodo.matrizFilas);
  const esFulfillment = periodo.tipo_servicio === "fulfillment";
  const soloLectura = !!periodo.soloLectura;
  const cantidadPaquetesEnvios = periodo.matrizFilas
    .filter(f => f.grupo !== "Extras")
    .reduce((acc, f) => acc + (Number(f.cantidad) || 0), 0)
    + (periodo.matrizFilas.find(f => f.item === "Turbos")?.cantidad || 0);

  const precioDespacho = periodo.precioDespachoConfigurado || 0;
  const precioDeposito = periodo.precioDepositoConfigurado || 0;
  const cantidadDespachoUltimaMilla = (t.cantidad_envios || 0) + (t.cantidad_turbo || 0);
  const cantidadCorreo = periodo.cantidadCorreo || 0;
  const montoDespachoUltimaMilla = cantidadDespachoUltimaMilla * precioDespacho;
  const montoDespachoCorreo = cantidadCorreo * precioDespacho;
  const montoDeposito = periodo.pallets * precioDeposito;
  const subtotalFulfillment = montoDeposito + montoDespachoUltimaMilla + montoDespachoCorreo;

  renderResumenLiquidacion("liq-cliente", periodo.matrizFilas);

  // Bug real 2026-11-27 (ya corregido, nota histórica): esta tarjeta
  // vivía en #liq-cliente-combos-extra (pensado para una fila de
  // controles chicos, sin wrap ni scroll) y con flex-basis "auto" creaba
  // una dependencia circular de ancho con la <table table-layout:fixed>
  // de adentro (Chromium la resolvía con un ancho sentinel de
  // ~1.000.000px). Ahora usa el mismo estilo que el resto de las
  // tarjetas (clase por defecto, sin overrides de ancho) — mismo
  // contenedor #liq-cliente-tarjetas, que ya tiene el overflow-x:auto
  // correcto.
  if(esFulfillment){
    document.getElementById("liq-cliente-tarjetas").insertAdjacentHTML("beforeend", `
      <div class="tarjeta-resumen-liquidacion tarjeta-fulfillment">
        <div class="tarjeta-resumen-header"><span>Servicio de Fulfillment</span></div>
        <table class="tabla-tarjeta-resumen tabla-tarjeta-resumen-fulfillment">
          <thead><tr><th>Concepto</th><th class="col-num">Cantidad</th><th class="col-num">Precio</th><th class="col-num">Total</th></tr></thead>
          <tbody>
            <tr>
              <td>Almacenamiento (pallets)</td>
              <td class="col-num"><input type="number" min="0" step="1" class="cel-input" id="liq-cliente-input-pallets" value="${periodo.pallets}" ${soloLectura ? "disabled" : ""} style="width:60px; text-align:right;" /></td>
              <td class="col-num">${formatearMoneda(precioDeposito)}</td>
              <td class="col-num">${formatearMoneda(montoDeposito)}</td>
            </tr>
            <tr>
              <td>Armado (Última Milla)</td>
              <td class="col-num"><input type="number" class="cel-input" value="${cantidadDespachoUltimaMilla}" disabled style="width:60px; text-align:right;" /></td>
              <td class="col-num">${formatearMoneda(precioDespacho)}</td>
              <td class="col-num">${formatearMoneda(montoDespachoUltimaMilla)}</td>
            </tr>
            <tr>
              <td>Armado (Correo)</td>
              <td class="col-num"><input type="number" min="0" step="1" class="cel-input" id="liq-cliente-input-correo" value="${cantidadCorreo}" ${soloLectura ? "disabled" : ""} style="width:60px; text-align:right;" /></td>
              <td class="col-num">${formatearMoneda(precioDespacho)}</td>
              <td class="col-num">${formatearMoneda(montoDespachoCorreo)}</td>
            </tr>
          </tbody>
        </table>
        <div class="tarjeta-resumen-pie"><span>Subtotal Fulfillment</span><span>${formatearMoneda(subtotalFulfillment)}</span></div>
      </div>
    `);
  }

  // Bug real 2026-11-26: "Monto total a pagar" salía de calcular_totales_
  // liquidacion_cliente() — una consulta SQL independiente de la que arma
  // las tarjetas (resumen_matriz_liquidacion_cliente), que puede divergir
  // en silencio (ej. un envío sin precio configurado para su tamaño/
  // cordón: cuenta para calcular_totales pero resumen_matriz no genera
  // ninguna fila de zona para él, al no tener con qué cruzar). Se calcula
  // el monto SUMANDO directamente las mismas filas que ya se ven en las
  // tarjetas — así el header NUNCA puede mostrar un número distinto al
  // que da sumar lo que está en pantalla, por construcción.
  //
  // Excepción: una liquidación YA GENERADA (la única que realmente cuenta)
  // muestra el monto CONGELADO que se guardó al confirmarla
  // (liquidaciones_clientes.monto_a_pagar) — y las tarjetas de abajo
  // también leen su propio congelado (liquidacion_cliente_detalle, ver
  // cargarResumenMatrizLiquidacion), así que header y tarjetas siempre
  // coinciden para una generada, pase lo que pase después con los precios.
  // Una ANULADA no tiene esta excepción — se recalcula en vivo (precio de
  // hoy), igual que un borrador, porque no cuenta como liquidación real y
  // si se la vuelve a generar debe tomar el precio vigente en ese momento.
  const montoTotal = (soloLectura && periodo.registroExistente && periodo.registroExistente.estado === "generada")
    ? (periodo.registroExistente.monto_a_pagar || 0)
    : periodo.matrizFilas.reduce((acc, f) => acc + (Number(f.monto) || 0), 0) + subtotalFulfillment;
  document.getElementById("liq-cliente-total-paquetes").textContent = cantidadPaquetesEnvios;
  document.getElementById("liq-cliente-monto-a-pagar").textContent = formatearMoneda(montoTotal);
  periodo.montoTotalCalculado = montoTotal;
  periodo.precioDespacho = precioDespacho;
  periodo.precioDeposito = precioDeposito;

  if(!soloLectura && esFulfillment){
    document.getElementById("liq-cliente-input-pallets").addEventListener("change", (e)=>{
      periodo.pallets = Number(e.target.value) || 0;
      renderResumenMatrizLiquidacion();
    });
    document.getElementById("liq-cliente-input-correo").addEventListener("change", (e)=>{
      periodo.cantidadCorreo = Number(e.target.value) || 0;
      renderResumenMatrizLiquidacion();
    });
  }
}

// Ya NO trae totales (eso sale de totalesDesdeMatriz(), ver arriba) —
// solo la config de precios de Fulfillment (despacho/depósito), que no
// está en resumen_matriz_liquidacion_cliente() porque no es un total,
// es un valor de catálogo. Pedido 2026-11-27: estos precios dejaron de
// ser editables por liquidación -- se usan tal cual vienen de Precios
// por Cliente, siempre.
async function cargarConfigPreciosLiquidacion(){
  const periodo = liquidacionClienteAbriendo;
  if(!periodo || periodo.tipo_servicio !== "fulfillment") return;
  const { data, error } = await sb.from("precios_cliente")
    .select("precio_despacho_envio,precio_deposito_pallet")
    .eq("did_cliente", periodo.did_cliente).eq("activo", true).is("vigente_hasta", null).maybeSingle();
  if(error){ console.error("Error cargando precios de Fulfillment:", error); return; }
  periodo.precioDespachoConfigurado = data?.precio_despacho_envio || 0;
  periodo.precioDepositoConfigurado = data?.precio_deposito_pallet || 0;
}

// Pedido 2026-12-07: esta función quedó para "borrador" únicamente -- el
// camino de "generada" (congela desglose + detalle itemizado) pasó a
// resolverse del lado de la base, en una sola transacción, con la RPC
// `generar_liquidacion_cliente` (ver botón Confirmar y acción rápida
// "Liquidar" de la grilla) -- mucho más rápido para clientes con miles de
// envíos, que antes implicaba traer y volver a subir el detalle entero por
// la red.
async function guardarTotalesLiquidacionCliente(periodo, t, estado){
  const payload = {
    did_cliente: periodo.did_cliente, tipo_servicio: periodo.tipo_servicio,
    fecha_inicio: periodo.fecha_inicio, fecha_fin: periodo.fecha_fin,
    estado, cantidad_pallets: periodo.pallets, cantidad_despacho_correo: periodo.cantidadCorreo || 0,
    precio_despacho_periodo: periodo.precioDespacho, precio_deposito_periodo: periodo.precioDeposito,
    total_envios: t.total_envios, cantidad_envios: t.cantidad_envios,
    total_turbo: t.total_turbo, cantidad_turbo: t.cantidad_turbo,
    total_adicional: t.total_adicional, cantidad_adicional: t.cantidad_adicional,
    total_descuento: t.total_descuento, cantidad_descuento: t.cantidad_descuento,
    total_deposito: periodo.pallets * periodo.precioDeposito,
    total_despacho: ((t.cantidad_envios || 0) + (t.cantidad_turbo || 0) + (periodo.cantidadCorreo || 0)) * periodo.precioDespacho,
    monto_a_pagar: periodo.montoTotalCalculado,
  };
  // Upsert por (did_cliente,fecha_inicio,fecha_fin): cubre crear de cero
  // y pisar un borrador existente (continuar) en el mismo camino.
  const { error } = await sb.from("liquidaciones_clientes").upsert(payload, { onConflict: "did_cliente,fecha_inicio,fecha_fin" });
  if(error){ console.error("Error guardando liquidación:", error); await mostrarAviso("No se pudo guardar."); return false; }
  return true;
}

async function guardarLiquidacionCliente(estado){
  const periodo = liquidacionClienteAbriendo;
  if(!periodo || !periodo.matrizFilas) return false;
  return guardarTotalesLiquidacionCliente(periodo, totalesDesdeMatriz(periodo.matrizFilas), estado);
}


export { prepararLiquidacionClientes };
