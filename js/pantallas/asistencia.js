// Asistencia de Repartidores (tabla editable, reemplaza la planilla de
// Google Sheets) + Operación en vivo (pantalla de consulta).
// Viene de index.html (Etapa 3c de migración a ES Modules, 2026-11-25).
// Usa el global "lucide" cargado por CDN en index.html.
import { filaEstado, mensajeEstado } from "../ui/estados.js";
import { sb } from "../core/supabase.js";
import { tituloNombre, tituloTexto } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico, crearMultiSelectGenerico } from "../ui/combos.js";
import { abrirModalAbm } from "../ui/modal-abm.js";
import { abmVehiculos, abmZonas } from "../admin/abm-simple.js";
import { abmTurnos } from "../admin/abm-turnos.js";
import { abmLocalidades } from "../admin/abm-localidades.js";
import { fechaART } from "../core/fechas.js";
import { _pct, _fmtPct } from "../core/porcentajes.js";
import { stateFallidos, cargarFallidos, normEspaciosNombre, claveRepartidorEnvio, claveRepartidorAsistencia } from "./fallidos.js";
import { stateSesion } from "../core/sesion.js";

// Las ventanas de impresión son documentos aparte: tienen que cargar Nunito
// ellas mismas y esperar a que esté lista antes de imprimir.
const FUENTE_IMPRESION = '<link href="https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800&display=swap" rel="stylesheet">';
function imprimirCuandoCargue(ventana){
  ventana.onload = async () => {
    // Con tope de tiempo: sin conexión a la fuente se imprime igual, con Arial.
    await Promise.race([
      Promise.all([400, 700, 800].map(p => ventana.document.fonts.load(`${p} 14px Nunito`))).catch(() => {}),
      new Promise(ok => setTimeout(ok, 3000)),
    ]);
    ventana.focus(); ventana.print();
  };
}


  // ======================================================================
  // Asistencia de Repartidores — reemplaza la planilla de Google Sheets.
  // Una fila por chofer asignado ese día en public.asistencia_diaria;
  // cualquier usuario autenticado puede leer/escribir (mismo criterio que
  // hoy: Soporte y Depósito editan la misma fila a lo largo del día, sin
  // fórmulas de por medio).
  // ======================================================================

  const TOLERANCIA_PUNTUALIDAD_MIN = 15;
  // Pedido 2026-12-04: Zona/Vehículo/Estado dejan de ser de opción única
  // ("Todas las zonas" o una sola) y pasan a ser multiselect (ej. elegir
  // CABA + Zona Norte a la vez) — por eso son arrays acá, no strings;
  // array vacío = sin filtro (se muestra todo), igual que antes "" vacío.
  const stateAsistencia = {
    fecha: fechaART(0), search: "", zona: [], filas: [],
    filtrosCol: {
      vehiculo: [], estado: [],
      asiste_soporte: "", pallet_listo_deposito: "", confirma_retiro_soporte: "",
      llego_deposito: "", pallet_retirado_deposito: "",
    },
    sort: { key: null, dir: "asc" },
  };
  // Estado se filtra por LABEL legible (lo que ve el usuario en el
  // checkbox, ej. "Retirado / en ruta") en vez del color interno (ej.
  // "verde") -- ese color no es un dato amigable para mostrar tildado en
  // el botón del multiselect ("verde, azul" diría poco). Este mapa
  // traduce el label elegido al color que de verdad usa el filtro.
  const ESTADO_FILTRO_COLOR_POR_LABEL = {
    "Retirado / en ruta": "verde",
    "En camino / pallet listo": "azul",
    "Asistencia confirmada": "amarillo",
    "Sin confirmar": "gris",
    "Alerta": "rojo",
  };

  // Pedido 2026-12-03: pantalla colaborativa (Soporte/Depósito tildando
  // checks a la vez desde distintas pestañas) — se pidió explícitamente que
  // se comporte "como Google Sheets": el cambio de un usuario tiene que
  // verse solo en la pantalla de los demás, sin que nadie tenga que
  // refrescar. Se resuelve con Supabase Realtime (requiere la tabla
  // agregada a la publicación `supabase_realtime`, ver migración
  // 2026-12-03_realtime_asistencia_diaria.sql). Un solo canal a la vez,
  // filtrado por la fecha que se está mirando — se recrea cada vez que
  // cambia la fecha (ver suscribirRealtimeAsistencia()).
  let canalAsistencia = null;
  // Si llega un cambio remoto mientras el usuario está escribiendo texto
  // libre (Observaciones), un repintado completo de la tabla le borraría lo
  // que todavía no guardó (el valor solo se graba al salir del campo, no en
  // cada tecla) — se difiere el repintado hasta que el campo pierda el
  // foco en vez de aplicarlo al toque.
  let renderDiferidoAsistencia = false;

  function solicitarRenderAsistencia(){
    const activo = document.activeElement;
    const editandoTexto = activo && activo.classList && activo.classList.contains("cel-input")
      && activo.tagName === "INPUT" && activo.type === "text" && activo.closest("#tabla-asistencia");
    if(editandoTexto){ renderDiferidoAsistencia = true; return; }
    renderAsistencia();
  }

  function aplicarCambioRealtimeAsistencia({ eventType, new: nueva, old: vieja }){
    if(eventType === "DELETE"){
      stateAsistencia.filas = stateAsistencia.filas.filter(f => f.id !== vieja.id);
    } else {
      const idx = stateAsistencia.filas.findIndex(f => f.id === nueva.id);
      if(idx === -1) stateAsistencia.filas.push(nueva);
      else stateAsistencia.filas[idx] = nueva;
    }
    solicitarRenderAsistencia();
  }

  function suscribirRealtimeAsistencia(fecha){
    if(canalAsistencia){ sb.removeChannel(canalAsistencia); canalAsistencia = null; }
    canalAsistencia = sb.channel(`asistencia_diaria_${fecha}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "asistencia_diaria", filter: `fecha=eq.${fecha}` }, aplicarCambioRealtimeAsistencia)
      .subscribe();
  }

  // Se llama al salir de la pantalla (ver seleccionarVista() en index.html)
  // para no dejar el canal abierto sin nadie mirándolo.
  export function desuscribirRealtimeAsistencia(){
    if(canalAsistencia){ sb.removeChannel(canalAsistencia); canalAsistencia = null; }
  }

  function diaDeSemanaAsistencia(fechaISO){
    const [y,m,d] = fechaISO.split("-").map(Number);
    return new Date(y, m-1, d).getDay(); // 0=domingo ... 6=sábado
  }

  // Bug real 2026-12-10: `asistencia_diaria.turno` es `time` en la base,
  // así que al leerlo vuelve como texto CON segundos ("13:00:00"), pero
  // `choferes_roster_turno.turno` es `text` y se guarda SIN segundos
  // ("13:00") -- una clave `nombre::turno` armada sin normalizar nunca
  // matchea entre los dos lados, así que el código creía que una fila ya
  // cargada no existía e intentaba insertarla de nuevo (choque real
  // contra la base: error 409, "No se pudo agregar a todos los
  // repartidores."). Toda clave de comparación nombre+turno pasa por acá,
  // de los dos lados, para que "13:00" y "13:00:00" sean la misma clave.
  function claveRepartidorTurno(nombre, turno){
    return `${nombre}::${turno ? String(turno).slice(0, 5) : ""}`;
  }

  // Pedido 2026-12-09: zona/localidades dejaron de ser un valor único por
  // repartidor -- cada turno de choferes_roster_turno trae su propia
  // zona/localidades (ver abrirTurnosChofer() en js/admin/choferes.js).
  async function turnosDelRoster(idsChofer){
    if(!idsChofer.length) return new Map();
    const { data, error } = await sb.from("choferes_roster_turno")
      .select("chofer_id,turno,zona,localidades").in("chofer_id", idsChofer).order("orden");
    if(error){ console.error("Error cargando choferes_roster_turno:", error); return new Map(); }
    const mapa = new Map();
    (data || []).forEach(t => {
      if(!mapa.has(t.chofer_id)) mapa.set(t.chofer_id, []);
      mapa.get(t.chofer_id).push(t);
    });
    return mapa;
  }

  function fechaAsistenciaActual(){
    return stateAsistencia.fecha || fechaART(0);
  }

  // Pedido 2026-12-04: antes era un combo "Hoy/Ayer/Elegir fecha…" + un
  // <input type="date"> que solo aparecía con "Elegir fecha" — se simplifica
  // a un único campo de fecha, siempre visible, que arranca en el día de
  // hoy (ART) y deja elegir cualquier otro directamente del calendario
  // nativo del navegador (mismo widget que ya usa Picking Tamaños).
  const inputFechaAsistencia = document.getElementById("fecha-asistencia-input");
  inputFechaAsistencia.value = stateAsistencia.fecha;
  inputFechaAsistencia.addEventListener("change", (e)=>{
    stateAsistencia.fecha = e.target.value || fechaART(0);
    cargarAsistencia();
  });
  document.getElementById("buscar-asistencia").addEventListener("input", (e)=>{
    stateAsistencia.search = e.target.value.toLowerCase();
    renderAsistencia();
  });
  // Multiselect (pedido 2026-12-04: poder elegir más de un valor a la vez,
  // ej. Zona "CABA" + "Zona Norte") — mismo widget de checkboxes que ya usa
  // el modal ABM para "Localidades", con onChange para filtrar en vivo.
  crearMultiSelectGenerico("combo-zona-asistencia", {
    onChange: (marcados) => { stateAsistencia.zona = marcados; renderAsistencia(); },
    textoVacio: "Todas las zonas",
  });
  crearMultiSelectGenerico("combo-vehiculo-asistencia", {
    onChange: (marcados) => { stateAsistencia.filtrosCol.vehiculo = marcados.map(v => v.toLowerCase()); renderAsistencia(); },
    textoVacio: "Todos",
  });
  crearMultiSelectGenerico("combo-estado-asistencia", {
    onChange: (marcados) => {
      stateAsistencia.filtrosCol.estado = marcados.map(l => ESTADO_FILTRO_COLOR_POR_LABEL[l]).filter(Boolean);
      renderAsistencia();
    },
    textoVacio: "Todos",
  });
  // Pedido 2026-12-04: además de Zona/Vehículo/Estado, el popover "Filtrar"
  // suma un combo Sí/No por cada paso booleano (Asiste, Pallet listo,
  // Confirma retiro, Llegó a depósito, Pallet retirado) — mismo patrón que
  // Vehículo/Estado de arriba, un combo fijo por campo.
  [
    "asiste_soporte", "pallet_listo_deposito", "confirma_retiro_soporte",
    "llego_deposito", "pallet_retirado_deposito",
  ].forEach(campo=>{
    crearComboGenerico(`combo-${campo.replace(/_/g, "-")}-asistencia`, (valor)=>{
      stateAsistencia.filtrosCol[campo] = valor;
      renderAsistencia();
    });
  });

  // Popover "Filtrar" (Zona/Vehículo/Estado + los 5 pasos booleanos) de
  // Asistencia — mismo singleton que el resto (crearPopoverGenerico), para
  // que no se superponga con "Columnas" ni con ningún otro combo abierto.
  crearPopoverGenerico("popover-filtros-asistencia");
  crearPopoverGenerico("popover-imprimir-asistencia");

  document.querySelectorAll('#vista-repa-asistencia th.ordenable').forEach(th=>{
    th.addEventListener("click", ()=>{
      const key = th.dataset.sort;
      if(stateAsistencia.sort.key === key) stateAsistencia.sort.dir = stateAsistencia.sort.dir === "asc" ? "desc" : "asc";
      else stateAsistencia.sort = { key, dir: "asc" };
      renderAsistencia();
    });
  });

  let iconosEstadoPrecalentados = false;

  export async function cargarAsistencia(){
    if(!iconosEstadoPrecalentados){ precalentarIconosEstado(); iconosEstadoPrecalentados = true; }
    const fecha = fechaAsistenciaActual();
    const { data: filas, error } = await sb.from("asistencia_diaria").select("*").eq("fecha", fecha).order("id");
    if(error){
      console.error("Error cargando asistencia_diaria:", error);
      document.getElementById("tabla-asistencia").innerHTML = filaEstado(15, `Error cargando los datos.`);
      return;
    }
    stateAsistencia.filas = filas || [];
    renderAsistencia();
    suscribirRealtimeAsistencia(fecha);

    // cargarFallidos() ya NO bloquea el primer pintado de la tabla — bug
    // real 2026-12-03: antes se esperaba (Promise.all) junto con
    // asistencia_diaria, y al ser la consulta más pesada (3 llamadas en
    // serie contra "envios"/"fallidos_seguimiento", ver cargarFallidos())
    // la pantalla tardaba varios segundos en mostrar algo aunque los datos
    // de asistencia ya estuvieran listos. calcularEstadoChofer() necesita
    // stateFallidos.filas para "N fallidos pendientes" (ver
    // contarFallidosPendientesPorRepartidor, pedido 2026-11-18), así que se
    // sigue cargando siempre (aunque nunca se haya entrado a Fallidos y
    // Cambios) — pero ahora en paralelo, y la tabla se repinta sola cuando
    // termina para sumar esos badges. El guard de fecha evita repintar con
    // datos viejos si el usuario ya cambió de fecha mientras tanto.
    cargarFallidos().then(()=>{
      if(fechaAsistenciaActual() === fecha) solicitarRenderAsistencia();
    });
  }

  // Los indicadores (% asistencia, % llegada a tiempo, % pallet retirado)
  // ya se muestran en "Operación en vivo" — no hace falta repetirlos acá
  // (esta pantalla es la operativa, la de consulta es la otra).
  function horaATimestamp(fecha, horaStr){
    if(!horaStr) return null;
    return new Date(`${fecha}T${horaStr}`).getTime();
  }

  // Columnas de paso a paso, en el mismo orden secuencial que la planilla
  // vieja (J,L,M,O,Q,S,U) — ver reglas_de_negocio.md para el detalle del
  // flujo Soporte/Depósito.
  const COLUMNAS_BOOL_ASISTENCIA = [
    "asiste_soporte",
    "pallet_listo_deposito", "confirma_retiro_soporte", "llego_deposito",
    "pallet_retirado_deposito",
  ];
  const COLUMNAS_HORA_ASISTENCIA = [
    "hora_aviso_soporte", "hora_pallet_listo",
    "hora_confirma_retiro", "hora_llegada", "hora_pallet_retirado",
  ];

  // "Tiene fallidos"/"Fallidos recibidos" dejaron de ser checkboxes manuales
  // acá (pedido 2026-11-18) — se calculan en vivo contra Fallidos y Cambios,
  // que ya es la fuente real de esa información (incluido lo que marca el
  // escaneo QR como "Recibido en planta"). Devuelve nombre -> cantidad de
  // casos con Estatus "Pendiente" asignados a ese repartidor.
  // Indexa cada pendiente bajo las DOS claves posibles (por ID de
  // Lightdata y por nombre normalizado), no solo la "mejor" — si no, un
  // repartidor con el envío ya vinculado por ID pero cuya fila de
  // asistencia_diaria todavía no tiene lightdata_id (filas de antes de
  // este cambio, ver claveRepartidorAsistencia) nunca matchea aunque sea
  // la misma persona (bug real 2026-11-19, caso Fiorella Souza: envíos
  // con chofer_lightdata_id=1093, asistencia con lightdata_id=null).
  function contarFallidosPendientesPorRepartidor(){
    const mapa = new Map();
    for(const f of stateFallidos.filas){
      if(f.estatus !== "pendiente") continue;
      const claves = new Set([
        claveRepartidorEnvio(f.envio),
        `nombre:${normEspaciosNombre(f.envio.cadete) || "Sin repartidor"}`,
      ]);
      for(const clave of claves){
        mapa.set(clave, (mapa.get(clave) || 0) + 1);
      }
    }
    return mapa;
  }

  // Réplica del ESTADO DEL CHOFER de la planilla (fórmula decodificada del
  // Sheet real) — es un valor calculado en el momento, no se guarda en la
  // base, así que siempre refleja el estado actual de los checks.
  // El ícono depende del PASO en el que está (no solo del color): dos
  // estados pueden compartir color (p.ej. "amarillo") pero son pasos muy
  // distintos del proceso — pedido 2026-11-15: con un ícono por color
  // nada más, varias combinaciones de checks distintas terminaban
  // mostrando el mismo dibujito, y la única forma de notar la diferencia
  // era leyendo el tooltip. Ahora cada uno de los 8 estados posibles
  // tiene su propio ícono, y el color sigue marcando la urgencia.
  function calcularEstadoChofer(f){
    let base, color, icono;
    if(f.pallet_retirado_deposito){ base = "Retirado / En ruta"; color = "verde"; icono = "check-circle-2"; }
    else if(f.llego_deposito){
      if(f.pallet_listo_deposito){ base = "Pallet listo para retirar"; color = "azul"; icono = "package-check"; }
      else { base = "Llegó - Sin pallet"; color = "azul"; icono = "door-open"; }
    }
    else if(f.confirma_retiro_soporte){ base = "En camino al depósito"; color = "azul"; icono = "truck"; }
    else if(f.pallet_listo_deposito){
      if(f.asiste_soporte){ base = "Pallet listo - esperando repartidor"; color = "amarillo"; icono = "package"; }
      else { base = "No asiste - pallet armado"; color = "rojo"; icono = "alert-triangle"; }
    }
    else if(f.asiste_soporte){ base = "Asistencia confirmada"; color = "amarillo"; icono = "check"; }
    else { base = "Sin confirmar / No asiste"; color = "gris"; icono = "circle-dashed"; }

    const pendientes = contarFallidosPendientesPorRepartidor().get(claveRepartidorAsistencia(f)) || 0;
    if(pendientes > 0){
      base += ` · ${pendientes} fallido${pendientes === 1 ? "" : "s"} pendiente${pendientes === 1 ? "" : "s"}`;
      if(color !== "rojo") color = "amarillo";
    }
    return { label: base, color, icono };
  }

  // Pedido 2026-12-09 (bug real reportado: "tildo un check y tarda hasta
  // 2 segundos en reflejarse, pero Convocar es instantáneo"): la causa
  // real era `renderAsistencia()` -- reconstruye TODA la tabla (cientos
  // de filas) y llama a `lucide.createIcons()`, que rescanea TODO el
  // documento buscando `[data-lucide]` -- en el hilo principal, bloqueando
  // la página justo después del click. "Convocar" nunca llamaba a
  // `renderAsistencia()`, por eso siempre fue instantáneo. La solución NO
  // es evitar actualizar el ícono de Estado, es no reconstruir TODA la
  // tabla para actualizar UNA fila: `actualizarFilaTrasCambio()` toca solo
  // el `<tr>` afectado, y los íconos de Estado (un set chico y fijo, 8
  // posibles) se renderizan una sola vez al cargar la pantalla y se
  // reutilizan como HTML ya armado -- cero llamadas a `lucide.createIcons()`
  // por click.
  const ICONOS_ESTADO_POSIBLES = ["check-circle-2", "package-check", "door-open", "truck", "package", "alert-triangle", "check", "circle-dashed"];
  const cacheIconosEstado = {};
  function precalentarIconosEstado(){
    const tmp = document.createElement("div");
    tmp.style.cssText = "position:absolute; width:0; height:0; overflow:hidden;";
    tmp.innerHTML = ICONOS_ESTADO_POSIBLES.map(n => `<i data-lucide="${n}"></i>`).join("");
    document.body.appendChild(tmp);
    lucide.createIcons();
    ICONOS_ESTADO_POSIBLES.forEach((n, i) => { cacheIconosEstado[n] = tmp.children[i].outerHTML; });
    tmp.remove();
  }

  function actualizarFilaTrasCambio(id){
    const fila = stateAsistencia.filas.find(f => f.id === id);
    const tr = document.querySelector(`#tabla-asistencia tr[data-id="${id}"]`);
    if(!fila || !tr) return;

    const celdaHora = tr.querySelector('[data-col="hora_pallet_listo"]');
    if(celdaHora){
      celdaHora.textContent = fila.hora_pallet_listo ? fila.hora_pallet_listo.slice(0, 5) : "—";
      celdaHora.classList.toggle("muted", !fila.hora_pallet_listo);
    }

    const estado = calcularEstadoChofer(fila);
    const spanEstado = tr.querySelector(".estado-icono-fila");
    if(spanEstado){
      spanEstado.className = `estado-icono-fila ${estado.color}`;
      spanEstado.dataset.tip = estado.label;
      spanEstado.innerHTML = cacheIconosEstado[estado.icono] || "";
    }
  }

  const COLUMNAS_TEXTO_ASISTENCIA = ["zona", "tipo_vehiculo", "localidades", "observaciones"];

  // Pedido 2026-12-09 (bug real reportado): un check con hora asociada
  // (ej. "Pallet listo") hacía DOS updates separados (uno para el booleano,
  // otro para hora_pallet_listo) -- cada `update()` dispara su PROPIO
  // evento de Realtime, y como este mismo cliente está suscripto al canal,
  // se recibía su propio primer update (booleano=true, hora todavía null
  // en la base) y repintaba la fila ANTES de que el segundo update
  // terminara, haciendo que la hora apareciera/desapareciera/reapareciera
  // (y, si los dos eventos se entrelazaban con el siguiente click, hasta
  // el checkbox parecía destildarse solo). Un solo `update()` con ambos
  // campos a la vez es un solo evento de Realtime, sin ventana intermedia.
  async function guardarCambiosAsistencia(id, cambios){
    const { error } = await sb.from("asistencia_diaria").update(cambios).eq("id", id);
    if(error) console.error(`Error guardando fila ${id}:`, error, cambios);
  }

  function renderAsistencia(){
    let filas = stateAsistencia.filas;
    if(stateAsistencia.zona.length) filas = filas.filter(f => stateAsistencia.zona.includes(f.zona || ""));
    if(stateAsistencia.search) filas = filas.filter(f => (f.nombre || "").toLowerCase().includes(stateAsistencia.search));
    const filtroVeh = stateAsistencia.filtrosCol.vehiculo;
    if(filtroVeh.length) filas = filas.filter(f => filtroVeh.includes((f.tipo_vehiculo || "").toLowerCase()));
    const filtroEstado = stateAsistencia.filtrosCol.estado;
    if(filtroEstado.length) filas = filas.filter(f => filtroEstado.includes(calcularEstadoChofer(f).color));
    [
      "asiste_soporte", "pallet_listo_deposito", "confirma_retiro_soporte",
      "llego_deposito", "pallet_retirado_deposito",
    ].forEach(campo=>{
      const v = stateAsistencia.filtrosCol[campo];
      if(v) filas = filas.filter(f => Boolean(f[campo]) === (v === "si"));
    });

    const ORDEN_CAMPOS_ASISTENCIA = {
      nombre: f => (f.nombre || "").toLowerCase(),
      tipo_vehiculo: f => (f.tipo_vehiculo || "").toLowerCase(),
      turno: f => f.turno || "99:99",
      zona: f => (f.zona || "").toLowerCase(),
      localidades: f => (f.localidades || "").toLowerCase(),
      observaciones: f => (f.observaciones || "").toLowerCase(),
      asiste_soporte: f => f.asiste_soporte ? 1 : 0,
      pallet_listo_deposito: f => f.pallet_listo_deposito ? 1 : 0,
      confirma_retiro_soporte: f => f.confirma_retiro_soporte ? 1 : 0,
      llego_deposito: f => f.llego_deposito ? 1 : 0,
      pallet_retirado_deposito: f => f.pallet_retirado_deposito ? 1 : 0,
      hora_pallet_listo: f => f.hora_pallet_listo || "",
      estado: f => calcularEstadoChofer(f).label,
    };
    const { key, dir } = stateAsistencia.sort;
    if(key){
      const accessor = ORDEN_CAMPOS_ASISTENCIA[key];
      filas = filas.slice().sort((a, b)=>{
        const va = accessor(a), vb = accessor(b);
        if(va < vb) return dir === "asc" ? -1 : 1;
        if(va > vb) return dir === "asc" ? 1 : -1;
        return 0;
      });
    }
    document.querySelectorAll("#vista-repa-asistencia th.ordenable").forEach(th=>{
      const flecha = th.querySelector(".flecha");
      if(!flecha) return;
      if(th.dataset.sort === key){
        flecha.textContent = dir === "asc" ? "▲" : "▼";
        flecha.classList.add("activa");
      } else {
        flecha.textContent = "↕";
        flecha.classList.remove("activa");
      }
    });

    const totalCargados = stateAsistencia.filas.length;
    document.getElementById("asistencia-resumen").textContent = totalCargados
      ? (filas.length === totalCargados
        ? `Mostrando ${totalCargados} repartidor(es).`
        : `Mostrando ${filas.length} de ${totalCargados} repartidor(es).`)
      : "";

    const tbody = document.getElementById("tabla-asistencia");
    if(!filas.length){
      tbody.innerHTML = filaEstado(15, `Sin repartidores cargados para esta fecha. Usá "Agregar repartidor" para empezar.`);
      return;
    }

    tbody.innerHTML = filas.map(f => {
      const estado = calcularEstadoChofer(f);
      let html = `<tr data-id="${f.id}">`;
      html += `<td class="celda-texto-solo">${(f.nombre || "(sin nombre)")}</td>`;
      html += `<td class="celda-texto-solo${f.tipo_vehiculo ? "" : " muted"}" data-col="tipo_vehiculo">${f.tipo_vehiculo ? tituloTexto(f.tipo_vehiculo) : "—"}</td>`;
      html += `<td class="celda-texto-solo${f.turno ? "" : " muted"}" data-col="turno">${f.turno ? f.turno.slice(0,5) : "—"}</td>`;
      html += `<td class="celda-texto-solo${f.zona ? "" : " muted"}" data-col="zona" title="${(f.zona || "").replace(/"/g, "&quot;")}">${f.zona ? tituloTexto(f.zona) : "—"}</td>`;
      html += `<td class="celda-texto-solo${f.localidades ? "" : " muted"}" data-col="localidades" title="${(f.localidades || "").replace(/"/g, "&quot;")}">${f.localidades ? tituloTexto(f.localidades) : "—"}</td>`;
      html += `<td data-col="observaciones"><input class="cel-input ancho" data-campo="observaciones" placeholder="Ej: no asiste hoy" value="${(f.observaciones || "").replace(/"/g, "&quot;")}" /></td>`;
      html += `<td class="e-text-align-center" data-col="convocar"><input type="checkbox" class="cel-input" data-campo="convocar" ${f.convocar ? "checked" : ""} /></td>`;
      html += `<td class="e-text-align-center" data-col="asiste_soporte"><input type="checkbox" class="cel-input" data-campo="asiste_soporte" title="${tituloAuditoriaCheck(f, "asiste_soporte")}" ${f.asiste_soporte ? "checked" : ""} /></td>`;
      html += `<td class="e-text-align-center" data-col="pallet_listo_deposito"><input type="checkbox" class="cel-input" data-campo="pallet_listo_deposito" title="${tituloAuditoriaCheck(f, "pallet_listo_deposito")}" ${f.pallet_listo_deposito ? "checked" : ""} /></td>`;
      html += `<td class="celda-texto-solo${f.hora_pallet_listo ? "" : " muted"}" data-col="hora_pallet_listo">${f.hora_pallet_listo ? f.hora_pallet_listo.slice(0,5) : "—"}</td>`;
      html += `<td class="e-text-align-center" data-col="confirma_retiro_soporte"><input type="checkbox" class="cel-input" data-campo="confirma_retiro_soporte" title="${tituloAuditoriaCheck(f, "confirma_retiro_soporte")}" ${f.confirma_retiro_soporte ? "checked" : ""} /></td>`;
      html += `<td class="e-text-align-center" data-col="llego_deposito"><input type="checkbox" class="cel-input" data-campo="llego_deposito" title="${tituloAuditoriaCheck(f, "llego_deposito")}" ${f.llego_deposito ? "checked" : ""} /></td>`;
      html += `<td class="e-text-align-center" data-col="pallet_retirado_deposito"><input type="checkbox" class="cel-input" data-campo="pallet_retirado_deposito" title="${tituloAuditoriaCheck(f, "pallet_retirado_deposito")}" ${f.pallet_retirado_deposito ? "checked" : ""} /></td>`;
      html += `<td class="col-estado-asist"><span class="estado-icono-fila ${estado.color}" tabindex="0" role="img" data-tip="${estado.label.replace(/"/g, "&quot;")}"><i data-lucide="${estado.icono}"></i></span></td>`;
      html += `<td class="col-opciones"><span class="opciones-fila">`;
      html += `<button type="button" class="btn-icono-chico editar" title="Editar datos del repartidor" data-id="${f.id}"><i data-lucide="pencil"></i></button>`;
      html += `<button type="button" class="btn-icono-chico detalle" title="Ver detalle (horas, impreso)" data-id="${f.id}"><i data-lucide="list"></i></button>`;
      html += `<button type="button" class="btn-icono-chico borrar" title="Borrar fila" data-id="${f.id}"><i data-lucide="trash-2"></i></button>`;
      html += `</span></td>`;
      html += `</tr>`;
      return html;
    }).join("");
    lucide.createIcons();
    aplicarColumnasVisiblesAsistencia();
  }

  // Autoguardado por celda: delegado en el tbody (las filas se redibujan
  // enteras en cada carga, así que el listener va en el contenedor fijo).
  // El auto-estampado de hora (K,N,P,R,T,V en el Sheet: se graba la primera
  // vez que el check pasa a true, se limpia si vuelve a false) se replica
  // acá, ya que son las que alimentan los indicadores.
  const CHECK_A_HORA = {
    asiste_soporte: "hora_aviso_soporte",
    pallet_listo_deposito: "hora_pallet_listo",
    confirma_retiro_soporte: "hora_confirma_retiro",
    llego_deposito: "hora_llegada",
    pallet_retirado_deposito: "hora_pallet_retirado",
  };

  // Pedido 2026-12-18: tooltip con quién tildó cada check y cuándo
  // (auditoria_checks, jsonb) — solo existe para lo marcado DESDE que se
  // agregó este registro, nada retroactivo.
  function tituloAuditoriaCheck(f, campo){
    const a = (f.auditoria_checks || {})[campo];
    if(!a) return "Sin registro de quién lo marcó (anterior a este control).";
    const fecha = new Date(a.hora);
    const fechaTexto = isNaN(fecha) ? a.hora : fecha.toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    return `Marcado por ${a.usuario} el ${fechaTexto}`.replace(/"/g, "&quot;");
  }

  document.getElementById("tabla-asistencia").addEventListener("change", (e)=>{
    const input = e.target.closest(".cel-input");
    if(!input) return;
    const tr = input.closest("tr");
    const id = Number(tr.dataset.id);
    const campo = input.dataset.campo;
    const valor = input.type === "checkbox" ? input.checked : (input.value || null);
    const fila = stateAsistencia.filas.find(f => f.id === id);
    if(!fila) return;

    // Optimista: se actualiza el estado local y se repinta YA, sin esperar
    // la ida y vuelta a Supabase — el guardado real va en paralelo, abajo.
    // (bug real 2026-11-15: esperar el `await` antes de repintar hacía
    // sentir que el ícono de Estado "no cambiaba" al tildar un check,
    // cuando en realidad solo estaba demorado por la red).
    fila[campo] = valor;
    const cambios = { [campo]: valor };

    const campoHora = CHECK_A_HORA[campo];
    if(campoHora){
      const nuevaHora = valor ? (fila[campoHora] || new Date().toTimeString().slice(0,8)) : null;
      if(nuevaHora !== fila[campoHora]){
        fila[campoHora] = nuevaHora;
        cambios[campoHora] = nuevaHora;
      }
    }

    // Pedido 2026-12-18: se detectaron checks de "Pallet listo" tildados
    // sin corresponder y no había forma de saber quién lo había hecho —
    // ningún check de esta pantalla registraba usuario, solo la hora.
    // Queda en un solo jsonb (no columnas sueltas por campo) para no
    // tener que migrar de nuevo si se audita un check nuevo.
    if(campoHora){
      const p = stateSesion.perfil;
      const usuario = p ? `${p.nombre || ""} ${p.apellido || ""}`.trim() : null;
      const auditoria = { ...(fila.auditoria_checks || {}) };
      auditoria[campo] = valor ? { usuario: usuario || "—", hora: new Date().toISOString() } : null;
      fila.auditoria_checks = auditoria;
      cambios.auditoria_checks = auditoria;
    }

    if(COLUMNAS_BOOL_ASISTENCIA.includes(campo)){
      actualizarFilaTrasCambio(id); // recalcula y repinta SOLO esta fila -- ver comentario arriba de la función
    }

    guardarCambiosAsistencia(id, cambios);
  });

  // Flush del repintado que haya quedado pendiente (ver renderDiferidoAsistencia
  // arriba) apenas el usuario termina de escribir en Observaciones.
  document.getElementById("tabla-asistencia").addEventListener("focusout", (e)=>{
    const input = e.target.closest(".cel-input");
    if(!input || input.type !== "text") return;
    if(renderDiferidoAsistencia){ renderDiferidoAsistencia = false; renderAsistencia(); }
  });

  document.getElementById("tabla-asistencia").addEventListener("click", async (e)=>{
    const btnEditar = e.target.closest(".btn-icono-chico.editar");
    if(btnEditar){
      abrirEditarChoferAsistencia(Number(btnEditar.dataset.id));
      return;
    }
    const btnDetalle = e.target.closest(".btn-icono-chico.detalle");
    if(btnDetalle){
      abrirDetalleAsistencia(Number(btnDetalle.dataset.id));
      return;
    }
    const btn = e.target.closest(".btn-icono-chico.borrar");
    if(!btn) return;
    const id = Number(btn.dataset.id);
    if(!(await mostrarConfirmacion("¿Borrar esta fila? No se puede deshacer."))) return;
    const { error } = await sb.from("asistencia_diaria").delete().eq("id", id);
    if(error){ console.error("Error borrando fila:", error); return; }
    stateAsistencia.filas = stateAsistencia.filas.filter(f => f.id !== id);
    renderAsistencia();
  });

  // Los datos "de roster" (nombre, vehículo, turno, zona, localidades) son
  // de solo lectura en la tabla — pedido 2026-11-15: se editaban sin
  // querer con un solo click. Para cambiarlos hace falta pasar por este
  // modal, como el resto de los ABM del sistema.
  function abrirEditarChoferAsistencia(id){
    const f = stateAsistencia.filas.find(x => x.id === id);
    if(!f) return;
    abrirModalAbm("Editar repartidor", [
      { clave: "nombre", label: "Nombre", tipo: "texto" },
      { clave: "tipo_vehiculo", label: "Vehículo", tipo: "select", opciones: abmVehiculos.obtenerActivos() },
      { clave: "turno", label: "Turno", tipo: "select", opciones: abmTurnos.obtenerActivos() },
      { clave: "zona", label: "Zona", tipo: "select", opciones: abmZonas.obtenerActivos() },
      { clave: "localidades", label: "Localidades", tipo: "multiselect", opciones: abmLocalidades.obtenerActivos() },
    ], { ...f, turno: f.turno ? f.turno.slice(0,5) : "" }, async (vals)=>{
      if(!vals.nombre){ await mostrarAviso("El nombre es obligatorio."); return false; }
      if(vals.turno === "") vals.turno = null;
      const { error } = await sb.from("asistencia_diaria").update(vals).eq("id", id);
      if(error){ console.error("Error editando chofer:", error); await mostrarAviso("No se pudo guardar."); return false; }
      Object.assign(f, vals);
      renderAsistencia();
    });
  }

  // Selector de columnas: oculta/muestra columnas no esenciales para que
  // entre toda la tabla sin scroll horizontal. Se recuerda por navegador
  // (localStorage), no por usuario de Supabase.
  const LS_COLUMNAS_ASISTENCIA = "mp_asistencia_columnas_ocultas";
  function columnasOcultasGuardadas(){
    try { return new Set(JSON.parse(localStorage.getItem(LS_COLUMNAS_ASISTENCIA) || "[]")); }
    catch { return new Set(); }
  }
  function guardarColumnasOcultas(set){
    try { localStorage.setItem(LS_COLUMNAS_ASISTENCIA, JSON.stringify([...set])); } catch {}
  }
  function aplicarColumnasVisiblesAsistencia(){
    const ocultas = columnasOcultasGuardadas();
    document.querySelectorAll("#tabla-asistencia-el [data-col]").forEach(el=>{
      el.classList.toggle("col-oculta", ocultas.has(el.dataset.col));
    });
  }
  document.querySelectorAll("#popover-columnas-asistencia .check-columna input").forEach(chk=>{
    const ocultas = columnasOcultasGuardadas();
    chk.checked = !ocultas.has(chk.dataset.col);
    chk.addEventListener("change", ()=>{
      const set = columnasOcultasGuardadas();
      if(chk.checked) set.delete(chk.dataset.col); else set.add(chk.dataset.col);
      guardarColumnasOcultas(set);
      aplicarColumnasVisiblesAsistencia();
    });
  });
  crearPopoverGenerico("popover-columnas-asistencia");

  function abrirDetalleAsistencia(id){
    const f = stateAsistencia.filas.find(x => x.id === id);
    if(!f) return;
    document.getElementById("modal-detalle-asistencia-titulo").textContent = `Detalle — ${tituloNombre(f.nombre) || "(sin nombre)"}`;
    // Pedido 2026-12-18: quién tildó cada check (auditoria_checks) se
    // muestra acá al lado de la hora -- solo existe para lo marcado DESDE
    // que se agregó este registro, nada retroactivo (ver tituloAuditoriaCheck).
    const quienMarco = (campo) => {
      const a = (f.auditoria_checks || {})[campo];
      return a ? ` — ${a.usuario}` : "";
    };
    const lineas = [
      ["Aviso de asistencia (soporte)", f.hora_aviso_soporte, f.asiste_soporte ? quienMarco("asiste_soporte") : ""],
      ["Fallidos pendientes (Fallidos y Cambios)", contarFallidosPendientesPorRepartidor().get(claveRepartidorAsistencia(f)) || 0, ""],
      ["Pallet listo (depósito)", f.pallet_listo_deposito ? f.hora_pallet_listo : "—", f.pallet_listo_deposito ? quienMarco("pallet_listo_deposito") : ""],
      ["Confirma retiro (soporte)", f.confirma_retiro_soporte ? f.hora_confirma_retiro : "—", f.confirma_retiro_soporte ? quienMarco("confirma_retiro_soporte") : ""],
      ["Llegó a depósito", f.llego_deposito ? f.hora_llegada : "—", f.llego_deposito ? quienMarco("llego_deposito") : ""],
      ["Pallet retirado (depósito)", f.pallet_retirado_deposito ? f.hora_pallet_retirado : "—", f.pallet_retirado_deposito ? quienMarco("pallet_retirado_deposito") : ""],
      ["Asignación de ruta impresa", f.impreso ? "Sí" : "No", ""],
    ];
    document.getElementById("modal-detalle-asistencia-cuerpo").innerHTML = lineas.map(([label, valor, quien]) => `
      <div class="linea-detalle-asist"><span>${label}</span><span class="hora-detalle">${(valor || "—").toString().slice(0,8) || "—"}${quien}</span></div>
    `).join("");
    document.getElementById("modal-detalle-asistencia").hidden = false;
    document.getElementById("modal-detalle-asistencia-reimprimir").dataset.id = id;
  }
  document.getElementById("modal-detalle-asistencia-cerrar").addEventListener("click", ()=>{
    document.getElementById("modal-detalle-asistencia").hidden = true;
  });
  document.getElementById("modal-detalle-asistencia").addEventListener("click", (e)=>{
    if(e.target.id === "modal-detalle-asistencia") document.getElementById("modal-detalle-asistencia").hidden = true;
  });
  // Reimprimir una asignación de ruta puntual (ya impresa o no) sin pasar
  // por el flujo masivo de "pendientes" — responde al pedido del usuario
  // de poder reimprimir una que ya se había impreso.
  document.getElementById("modal-detalle-asistencia-reimprimir").addEventListener("click", async ()=>{
    const id = Number(document.getElementById("modal-detalle-asistencia-reimprimir").dataset.id);
    const f = stateAsistencia.filas.find(x => x.id === id);
    if(!f) return;
    await imprimirAsignacionesDeRuta([f]);
  });

  // Construye y abre la ventana de impresión para un lote de asignaciones
  // de ruta (reemplaza generarRutasPDF() del Apps Script). Reutilizada
  // tanto por "Imprimir hojas de ruta" (lote de pendientes) como por
  // "Reimprimir" (una sola fila, desde el detalle).
  function construirHtmlAsignacionesRuta(filas, fechaHoja){
    const hojas = filas.map(f => `
      <section class="hoja">
        <div class="marca"><span class="marca-mercado">Mercado</span><span class="marca-packs">Packs</span></div>
        <h1>Asignación de ruta — ${fechaHoja.split("-").reverse().join("/")}</h1>
        <div class="fila-dato"><span class="etiqueta">Repartidor</span><span class="valor">${tituloNombre(f.nombre) || "—"}</span></div>
        <div class="fila-dato"><span class="etiqueta">Vehículo</span><span class="valor">${f.tipo_vehiculo ? tituloTexto(f.tipo_vehiculo) : "—"}</span></div>
        <div class="fila-dato"><span class="etiqueta">Turno</span><span class="valor">${f.turno ? f.turno.slice(0,5) : "—"}</span></div>
        <div class="fila-dato"><span class="etiqueta">Zona</span><span class="valor">${f.zona ? tituloTexto(f.zona) : "—"}</span></div>
        <div class="fila-dato"><span class="etiqueta">Localidades</span><span class="valor">${f.localidades ? tituloTexto(f.localidades) : "—"}</span></div>
        <div class="fila-dato"><span class="etiqueta">Observaciones</span><span class="valor">${f.observaciones || "—"}</span></div>
      </section>
    `).join("");
    return `
      <!doctype html><html><head><meta charset="utf-8">

      ${FUENTE_IMPRESION}<title>Asignación de ruta</title>
      <style>
        body{font-family:"Nunito",Arial,sans-serif; color:#1a1710; margin:0;}
        .hoja{page-break-after:always; padding:48px;}
        .hoja:last-child{page-break-after:auto;}
        .marca{font-size:15px; font-weight:800; margin-bottom:24px;}
        .marca-mercado{color:#1a1710;} .marca-packs{color:#F5B106;}
        h1{font-size:19px; border-bottom:3px solid #F5B106; padding-bottom:12px; margin:0 0 20px;}
        .fila-dato{display:flex; justify-content:space-between; padding:12px 0; border-bottom:1px solid #e3e0d6; font-size:15px;}
        .fila-dato .etiqueta{color:#777; text-transform:uppercase; font-size:12px; letter-spacing:.03em;}
        .fila-dato .valor{font-weight:700; font-size:17px;}
      </style>
      </head><body>${hojas}</body></html>
    `;
  }

  // El confirm (cuando corresponde) va ANTES de abrir la ventana, no
  // después: abre la ventana de impresión directamente y, al terminar de
  // imprimir, marca "Impreso" sola (evento afterprint) — sin un segundo
  // cartel de confirmación al volver a la pestaña (bug real 2026-11-15:
  // el orden viejo confundía porque el cartel aparecía recién al volver).
  async function imprimirAsignacionesDeRuta(filas){
    if(!filas.length) return;
    const fechaHoja = fechaAsistenciaActual();
    const ventana = window.open("", "_blank");
    if(!ventana){ await mostrarAviso("El navegador bloqueó la ventana de impresión. Habilitá los pop-ups para este sitio e intentá de nuevo."); return; }
    ventana.document.open();
    ventana.document.write(construirHtmlAsignacionesRuta(filas, fechaHoja));
    ventana.document.close();

    async function marcarImpresoYCerrar(){
      const ids = filas.map(f => f.id);
      const { error } = await sb.from("asistencia_diaria").update({ impreso: true }).in("id", ids);
      if(error){ console.error("Error marcando impreso:", error); return; }
      ids.forEach(id => { const fila = stateAsistencia.filas.find(f => f.id === id); if(fila) fila.impreso = true; });
      renderAsistencia();
    }
    ventana.onafterprint = () => { marcarImpresoYCerrar(); ventana.close(); };
    imprimirCuandoCargue(ventana);
  }

  // Pedido 2026-12-07: "Imprimir" pasa de una sola acción fija a un menú
  // con 2 opciones (hojas de ruta pendientes, ya existía, + el nuevo
  // listado de asistencia confirmada por turno/zona) — se cierra el
  // popover a mano al elegir una opción, mismo criterio que un combo.
  function cerrarPopoverImprimirAsistencia(){
    const panel = document.querySelector("#popover-imprimir-asistencia .panel-filtros-ruta");
    const btn = document.querySelector("#popover-imprimir-asistencia .btn-filtrar");
    if(panel) panel.hidden = true;
    if(btn) btn.setAttribute("aria-expanded", "false");
  }

  document.getElementById("btn-imprimir-rutas-pendientes").addEventListener("click", async ()=>{
    cerrarPopoverImprimirAsistencia();
    const pendientes = stateAsistencia.filas.filter(f => f.asiste_soporte && !f.impreso);
    if(!pendientes.length){ await mostrarAviso("No hay asignaciones de ruta pendientes de imprimir (todos los repartidores que asisten ya tienen la suya impresa — podés reimprimir una puntual desde su ícono de Detalle)."); return; }
    if(!(await mostrarConfirmacion(`¿Imprimir las ${pendientes.length} asignación(es) de ruta pendientes? Al terminar de imprimir se marcan automáticamente como "Impreso".`))) return;
    await imprimirAsignacionesDeRuta(pendientes);
  });

  // Pedido 2026-12-12: antes la única forma de reimprimir algo YA marcado
  // "Impreso" era entrar al detalle de CADA repartidor uno por uno (botón
  // Reimprimir en modal-detalle-asistencia-reimprimir) — útil para un caso
  // puntual, pero no para recuperarse de un problema de impresora que
  // afectó a todos los de hoy de una. Esta opción reimprime TODOS los que
  // asisten hoy (estén o no ya marcados "Impreso"), de nuevo en una sola
  // tanda.
  document.getElementById("btn-imprimir-rutas-todas").addEventListener("click", async ()=>{
    cerrarPopoverImprimirAsistencia();
    const todas = stateAsistencia.filas.filter(f => f.asiste_soporte);
    if(!todas.length){ await mostrarAviso("No hay repartidores que asistan hoy."); return; }
    if(!(await mostrarConfirmacion(`¿Reimprimir las ${todas.length} asignación(es) de ruta de hoy (estén o no ya impresas)?`))) return;
    await imprimirAsignacionesDeRuta(todas);
  });

  // Listado de asistencia confirmada, agrupado por turno (y, si hay más de
  // una zona elegida, también por zona) — pedido explícito 2026-12-07 (no
  // es una hoja por repartidor como la de rutas, es una sola planilla para
  // repartir en depósito/soporte).
  //
  // Pedido 2026-12-11 (2da vuelta): antes, elegir 2+ zonas abría 2+
  // VENTANAS de impresión separadas (una por zona). Ahora es una sola
  // ventana/documento, con un salto de página FIJO por zona (`.salto-
  // pagina`, page-break-before:always) -- cada zona arranca en su propia
  // hoja física, pero si esa zona tiene más de un turno, todos quedan
  // juntos dentro de esa misma hoja (el salto es por zona, no por turno).
  function construirBloqueZonaListado(zona, filas, fechaHoja, mostrarZona, esPrimera){
    const porTurno = new Map();
    filas.forEach(f => {
      const turno = f.turno ? f.turno.slice(0, 5) : "Sin turno";
      if(!porTurno.has(turno)) porTurno.set(turno, []);
      porTurno.get(turno).push(f);
    });
    const turnosOrdenados = ordenarTurnos([...porTurno.keys()]);
    const secciones = turnosOrdenados.map(turno => {
      const choferes = porTurno.get(turno);
      const filasHtml = choferes.map(f => `
        <tr>
          <td>${tituloNombre(f.nombre) || "—"}</td>
          <td>${f.tipo_vehiculo ? tituloTexto(f.tipo_vehiculo) : "—"}</td>
          <td>${f.localidades ? tituloTexto(f.localidades) : "—"}</td>
        </tr>
      `).join("");
      return `
        <section class="turno-seccion">
          <h2>Turno ${turno} <span class="cant">(${choferes.length})</span></h2>
          <table>
            <thead><tr><th>Repartidor</th><th>Vehículo</th><th>Localidades</th></tr></thead>
            <tbody>${filasHtml}</tbody>
          </table>
        </section>
      `;
    }).join("");
    return `
      <div class="zona-pagina${esPrimera ? "" : " salto-pagina"}">
        <div class="marca"><span class="marca-mercado">Mercado</span><span class="marca-packs">Packs</span></div>
        <h1>Asistencia confirmada por turno${mostrarZona ? " — " + tituloTexto(zona) : ""} — ${fechaHoja.split("-").reverse().join("/")}</h1>
        ${secciones || "<p>No hay repartidores con asistencia confirmada para esta fecha.</p>"}
      </div>
    `;
  }

  function construirHtmlListadoConfirmados(porZona, fechaHoja){
    const mostrarZona = porZona.length > 1;
    const bloques = porZona.map((b, i) => construirBloqueZonaListado(b.zona, b.filas, fechaHoja, mostrarZona, i === 0)).join("");
    return `
      <!doctype html><html><head><meta charset="utf-8">
      ${FUENTE_IMPRESION}<title>Asistencia confirmada</title>
      <style>
        body{font-family:"Nunito",Arial,sans-serif; color:#1a1710; margin:0; padding:36px;}
        .marca{font-size:15px; font-weight:800; margin-bottom:6px;}
        .marca-mercado{color:#1a1710;} .marca-packs{color:#F5B106;}
        h1{font-size:19px; border-bottom:3px solid #F5B106; padding-bottom:12px; margin:0 0 20px;}
        h2{font-size:16px; margin:26px 0 10px; page-break-after:avoid;}
        table{width:100%; border-collapse:collapse; margin-bottom:6px;}
        th, td{text-align:left; padding:6px 8px; font-size:13px; border-bottom:1px solid #e3e0d6;}
        th{color:#777; font-size:11px; text-transform:uppercase; letter-spacing:.03em;}
        /* Pedido 2026-12-09 (bug real: "muchos espacios en blanco" al
           imprimir): el salto de página no puede ir en TODA la sección de
           un turno -- si un turno largo no entra entero en lo que queda de
           la hoja, el navegador empujaría la sección COMPLETA a la
           siguiente, dejando el resto de la hoja anterior en blanco. Acá
           el único salto "duro" es el de zona (.salto-pagina); los turnos
           dentro de una misma zona pueden partirse libremente entre
           páginas. */
        .salto-pagina{page-break-before:always;}
      </style>
      </head><body>
        ${bloques}
      </body></html>
    `;
  }

  // Pedido 2026-12-09: antes este botón imprimía SIEMPRE todos los turnos
  // confirmados de una -- ahora abre un modal chico para elegir qué
  // turno(s) imprimir primero (ej. solo el de la mañana, sin sacar
  // también el de la tarde que todavía no hace falta).
  function ordenarTurnos(turnos){
    return [...turnos].sort((a, b) => {
      if(a === "Sin turno") return 1;
      if(b === "Sin turno") return -1;
      return a.localeCompare(b);
    });
  }

  // Pedido 2026-12-11: las opciones de turno/zona cambian según el día, así
  // que no se pueden fijar una sola vez con crearMultiSelectGenerico (lee
  // los checkboxes que existan en ESE momento) -- cada apertura del modal
  // se reconstruye el combo entero (botón + panel) desde cero y se lo crea
  // de nuevo, para no ir acumulando listeners duplicados sobre el mismo
  // botón de aperturas anteriores.
  // Pedido 2026-12-11 (2da vuelta): arrancan SIN tildar -- antes se abría
  // el modal con todo pre-elegido, así que quien imprime tenía que
  // DEStildar lo que no quería en vez de elegir a propósito lo que sí.
  function construirComboImprimirAsistencia(contenedorId, opciones){
    const cont = document.getElementById(contenedorId);
    cont.innerHTML = `
      <button type="button" class="combo-filtro-btn" aria-haspopup="true" aria-expanded="false">Elegir…</button>
      <div class="panel-filtros-ruta panel-multiselect" hidden>
        <div class="lista-multiselect">
          ${opciones.map(o => `<label class="check-columna" data-texto="${o.texto.toLowerCase()}"><input type="checkbox" value="${o.valor.replace(/"/g, "&quot;")}" /> ${o.texto}</label>`).join("")}
        </div>
      </div>
    `;
    cont.dataset.valorActual = "";
    crearMultiSelectGenerico(contenedorId, { textoVacio: "Elegir…" });
  }

  document.getElementById("btn-imprimir-listado-confirmados").addEventListener("click", async ()=>{
    cerrarPopoverImprimirAsistencia();
    const confirmados = stateAsistencia.filas.filter(f => f.asiste_soporte);
    if(!confirmados.length){ await mostrarAviso("No hay repartidores con asistencia confirmada para esta fecha."); return; }
    const turnos = ordenarTurnos([...new Set(confirmados.map(f => f.turno ? f.turno.slice(0, 5) : "Sin turno"))]);
    construirComboImprimirAsistencia("combo-turnos-imprimir-asistencia", turnos.map(t => ({ valor: t, texto: `Turno ${t}` })));
    // Pedido 2026-12-11: el listado se reparte a distintas personas según
    // zona (CABA/Zona Norte/etc.) -- antes salía todo junto en una sola
    // hoja. Se agrega acá el mismo patrón de checkboxes que ya usan los
    // turnos, con sus valores reales (no tituloTexto()) para que el
    // filtro siga comparando contra el dato crudo.
    const zonas = [...new Set(confirmados.map(f => f.zona || "Sin zona"))].sort();
    construirComboImprimirAsistencia("combo-zonas-imprimir-asistencia", zonas.map(z => ({ valor: z, texto: z === "Sin zona" ? "Sin zona" : tituloTexto(z) })));
    document.getElementById("modal-imprimir-asistencia-confirmada").hidden = false;
  });

  document.getElementById("modal-imprimir-asistencia-cerrar").addEventListener("click", ()=>{
    document.getElementById("modal-imprimir-asistencia-confirmada").hidden = true;
  });

  document.getElementById("modal-imprimir-asistencia-confirmar").addEventListener("click", async ()=>{
    const turnosElegidos = [...document.querySelectorAll("#combo-turnos-imprimir-asistencia input[type=checkbox]:checked")].map(c => c.value);
    if(!turnosElegidos.length){ await mostrarAviso("Elegí al menos un turno para imprimir."); return; }
    const zonasElegidas = [...document.querySelectorAll("#combo-zonas-imprimir-asistencia input[type=checkbox]:checked")].map(c => c.value);
    if(!zonasElegidas.length){ await mostrarAviso("Elegí al menos una zona para imprimir."); return; }
    document.getElementById("modal-imprimir-asistencia-confirmada").hidden = true;
    const confirmadosPorTurno = stateAsistencia.filas.filter(f => f.asiste_soporte
      && turnosElegidos.includes(f.turno ? f.turno.slice(0, 5) : "Sin turno"));

    // Pedido 2026-12-11 (2da vuelta): 1 sola ventana/documento de
    // impresión con un salto de página por zona (si hay 2+ turnos en una
    // misma zona, quedan juntos dentro de esa misma hoja) -- antes se
    // abría 1 ventana POR ZONA, lo que el navegador suele bloquear como
    // pop-ups en cadena.
    const porZona = zonasElegidas
      .map(zona => ({ zona, filas: confirmadosPorTurno.filter(f => (f.zona || "Sin zona") === zona) }))
      .filter(b => b.filas.length);
    if(!porZona.length){ await mostrarAviso("No hay repartidores con asistencia confirmada para esa combinación de turno(s) y zona(s)."); return; }
    const ventana = window.open("", "_blank");
    if(!ventana){ await mostrarAviso("El navegador bloqueó la ventana de impresión. Habilitá los pop-ups para este sitio e intentá de nuevo."); return; }
    ventana.document.open();
    ventana.document.write(construirHtmlListadoConfirmados(porZona, fechaAsistenciaActual()));
    ventana.document.close();
    imprimirCuandoCargue(ventana);
  });

  function filaAsistenciaVacia(f){
    return COLUMNAS_BOOL_ASISTENCIA.every(c => !f[c]) && COLUMNAS_HORA_ASISTENCIA.every(c => !f[c]) && !f.impreso;
  }

  // "Cargar repartidores": reemplaza prepararSiguienteDia() del Apps
  // Script. Pedido 2026-12-05: actúa sobre la fecha que se esté mirando en
  // ese momento (fechaAsistenciaActual()), no una fecha fija.
  //
  // Pedido 2026-12-10 (aclaración de la regla real): la carga NO filtra
  // por "convocar" -- solo mira `activo`. "Convocar" no decide quién se
  // carga, es un check aparte que se tilda día a día ACÁ, en la grilla.
  // Bug real 2026-12-12: "convocar" vivía en choferes_roster (dato del
  // REPARTIDOR), así que destildarlo un día lo dejaba destildado para
  // CUALQUIER otro día -- justo lo contrario de la intención original
  // ("la convocatoria cambia día a día", ver 2026-12-09_choferes_roster_
  // turno_y_convocar.sql). Se movió a asistencia_diaria.convocar (default
  // true, ver migración 2026-12-12b) -- un día nuevo SIEMPRE arranca con
  // todos tildados, y de ahí se destilda a mano para ESE día nada más,
  // igual que el resto de los checks de esta pantalla.
  //   1. Trae todos los repartidores ACTIVOS.
  //   2. Por cada uno, una fila por cada turno que tenga configurado (con
  //      su propia zona/localidades) -- si la fila del día ya existe, se
  //      actualizan esos datos sin tocar ningún check ya tildado; si no
  //      existe, se inserta.
  //   3. Un activo SIN ningún turno cargado en el ABM igual se carga, una
  //      sola vez (turno/zona/localidades en blanco).
  //   4. Cualquier fila del día que ya no corresponda (repartidor inactivo,
  //      o turno que ya no está en su configuración) se elimina -- pero
  //      solo si está completamente vacía. Si tiene algo cargado, se deja
  //      intacta y se avisa para revisarla a mano.
  // Pedido 2026-12-07: antes había que primero cambiar el campo de fecha
  // DE ARRIBA (de toda la pantalla) y después tocar este botón — reporte
  // real: "el usuario no la entiende" (no es obvio que un campo de fecha
  // ajeno al botón vaya a afectarlo). Se pide el día directamente en un
  // modal propio del botón, precargado con el día que se está mirando —
  // si se deja igual, carga/actualiza ese mismo día exactamente como
  // siempre; si se elige otro, al terminar la pantalla salta a mostrar
  // ese día (para no dejar un resultado invisible).
  document.getElementById("btn-cargar-repartidores").addEventListener("click", ()=>{
    document.getElementById("modal-cargar-repartidores-fecha").value = fechaAsistenciaActual();
    document.getElementById("modal-cargar-repartidores").hidden = false;
  });
  document.getElementById("modal-cargar-repartidores-cancelar").addEventListener("click", ()=>{
    document.getElementById("modal-cargar-repartidores").hidden = true;
  });
  document.getElementById("modal-cargar-repartidores").addEventListener("click", (e)=>{
    if(e.target.id === "modal-cargar-repartidores") document.getElementById("modal-cargar-repartidores").hidden = true;
  });
  document.getElementById("modal-cargar-repartidores-confirmar").addEventListener("click", async ()=>{
    const fecha = document.getElementById("modal-cargar-repartidores-fecha").value || fechaAsistenciaActual();
    document.getElementById("modal-cargar-repartidores").hidden = true;
    await ejecutarCargaRepartidores(fecha);
  });

  async function ejecutarCargaRepartidores(fecha){
    const fechaFmt = fecha.split("-").reverse().join("/");
    const diaSemana = diaDeSemanaAsistencia(fecha);
    if(diaSemana === 0){ await mostrarAviso(`El ${fechaFmt} es domingo: no hay operación, no se carga nada.`); return; }

    const query = sb.from("choferes_roster").select("id,nombre,tipo_vehiculo,asiste_sabado,es_backup,lightdata_id").eq("activo", true);
    const { data: roster, error } = diaSemana === 6 ? await query.eq("asiste_sabado", true) : await query;
    if(error){ console.error("Error cargando choferes_roster:", error); await mostrarAviso("No se pudo leer la lista de repartidores."); return; }
    if(!roster || !roster.length){ await mostrarAviso("No hay repartidores activos para cargar."); return; }

    const turnosPorChofer = await turnosDelRoster(roster.map(r => r.id));

    // Pedido 2026-12-03/09: un repartidor puede tener más de un turno, cada
    // uno con su propia zona/localidades — se expande acá a una fila por
    // turno vigente. `clavesVigentes` (nombre::turno) es lo que define qué
    // filas del día siguen correspondiendo, para la poda del paso 2.
    const filasExpandidas = [];
    const clavesVigentes = new Set();
    roster.forEach(r => {
      const turnos = turnosPorChofer.get(r.id) || [];
      if(!turnos.length){
        filasExpandidas.push({ ...r, turno: null, zona: null, localidades: null });
        clavesVigentes.add(claveRepartidorTurno(r.nombre, null));
      } else {
        turnos.forEach(t => {
          filasExpandidas.push({ ...r, turno: t.turno, zona: t.zona, localidades: t.localidades });
          clavesVigentes.add(claveRepartidorTurno(r.nombre, t.turno));
        });
      }
    });

    // Filas de asistencia que YA existen para esta fecha, para calcular la
    // poda (paso 2) — se pide fresco en vez de confiar en stateAsistencia,
    // por si "Cargar repartidores" se usa para un día distinto al que
    // está mirando la pantalla en este momento.
    const { data: filasDelDia, error: errorDia } = await sb.from("asistencia_diaria").select("*").eq("fecha", fecha);
    if(errorDia){ console.error("Error cargando asistencia_diaria:", errorDia); await mostrarAviso("No se pudo leer la asistencia de esa fecha."); return; }

    const aBorrar = [];
    const obsoletasConDatos = [];
    (filasDelDia || []).forEach(f => {
      const clave = claveRepartidorTurno(f.nombre, f.turno);
      if(clavesVigentes.has(clave)) return;
      if(filaAsistenciaVacia(f)) aBorrar.push(f.id);
      else obsoletasConDatos.push(f.nombre);
    });

    const avisoPoda = aBorrar.length ? ` Se van a borrar ${aBorrar.length} fila(s) vacía(s) que ya no corresponden (repartidor inactivo o turno removido).` : "";
    if(!(await mostrarConfirmacion(`¿Actualizar la lista de repartidores del ${fechaFmt}? Se van a cargar o actualizar ${filasExpandidas.length} repartidor(es).${avisoPoda}`))) return;

    const filasNuevas = filasExpandidas
      .slice()
      .sort((a, b) => {
        if(!!a.es_backup !== !!b.es_backup) return a.es_backup ? 1 : -1; // backups al final
        return (a.turno || "99:99").localeCompare(b.turno || "99:99");
      })
      .map(r => ({
        fecha, nombre: r.nombre, tipo_vehiculo: r.tipo_vehiculo,
        turno: r.turno, zona: r.zona, localidades: r.localidades, lightdata_id: r.lightdata_id,
      }));

    // Bug real 2026-12-10: un `upsert` con `onConflict: "fecha,nombre,turno"`
    // NUNCA detecta un conflicto contra una fila existente con turno=NULL
    // (un repartidor sin ningún turno cargado en choferes_roster_turno) --
    // en SQL, NULL no es igual a NULL ni siquiera para un constraint único
    // (`unique (fecha,nombre,turno)` permite cualquier cantidad de filas
    // con turno NULL repetido). Cada click de este botón insertaba una
    // fila NUEVA en vez de actualizar la existente (duplicados reales
    // encontrados en producción: hasta 9 filas vacías para un mismo
    // repartidor). Se resuelve haciendo el match a mano, en JS, contra
    // `filasDelDia` (ya cargado arriba para la poda) en vez de confiarle a
    // Postgres un ON CONFLICT que no puede funcionar con NULL -- UPDATE
    // por id para lo que ya existe, INSERT solo para lo que falta de
    // verdad.
    const idPorClave = new Map((filasDelDia || []).map(f => [claveRepartidorTurno(f.nombre, f.turno), f.id]));
    const paraActualizar = [];
    const paraInsertar = [];
    filasNuevas.forEach(r => {
      const id = idPorClave.get(claveRepartidorTurno(r.nombre, r.turno));
      if(id != null) paraActualizar.push({ id, ...r });
      else paraInsertar.push(r);
    });

    // Bug real 2026-12-10 (reportado: "se queda cargando mucho tiempo y no
    // borra nada"): actualizar de a UNA fila por vez, esperando cada ida y
    // vuelta a la red antes de seguir con la siguiente, es impracticable
    // con 200+ repartidores (varios minutos, y si cualquiera fallaba --
    // ej. el bug de formato de turno de arriba -- la función cortaba ahí
    // mismo y nunca llegaba a la poda, por eso tampoco borraba nada). Un
    // solo `upsert` por `id` (la clave primaria real, sin ambigüedad de
    // formato posible) actualiza TODAS las filas existentes en un único
    // pedido a la base.
    if(paraActualizar.length){
      const { error: errorUpd } = await sb.from("asistencia_diaria").upsert(paraActualizar, { onConflict: "id" });
      if(errorUpd){ console.error("Error actualizando repartidores:", errorUpd); await mostrarAviso("No se pudo actualizar a todos los repartidores."); return; }
    }
    if(paraInsertar.length){
      const { error: errorIns } = await sb.from("asistencia_diaria").insert(paraInsertar);
      if(errorIns){ console.error("Error agregando repartidores:", errorIns); await mostrarAviso("No se pudo agregar a todos los repartidores."); return; }
    }

    if(aBorrar.length){
      const { error: errorBorrar } = await sb.from("asistencia_diaria").delete().in("id", aBorrar);
      if(errorBorrar) console.error("Error podando filas obsoletas:", errorBorrar);
    }

    let mensaje = `Listo. Se actualizó la lista de repartidores del ${fechaFmt}.`;
    if(aBorrar.length) mensaje += ` Se eliminaron ${aBorrar.length} fila(s) vacía(s) que ya no correspondían.`;
    if(obsoletasConDatos.length) mensaje += ` Ojo: ${obsoletasConDatos.join(", ")} ya no corresponde(n), pero tienen datos cargados — revisalos a mano.`;
    await mostrarAviso(mensaje);
    // Si se cargó un día distinto al que se estaba mirando, la pantalla
    // salta a mostrarlo — si no, el resultado de la carga quedaría
    // invisible (seguiría viéndose el día de antes, sin nada nuevo).
    stateAsistencia.fecha = fecha;
    inputFechaAsistencia.value = fecha;
    cargarAsistencia();
  }

  // ======================================================================
  // Operación en vivo — pantalla de CONSULTA (no se edita acá, los checks
  // se tildan en "Asistencia de Repartidores"). Agrupa la asistencia de
  // hoy por zona y arma la lista de alertas, reemplaza lo que hoy se mira
  // en producción. Reutiliza COLUMNAS_BOOL_ASISTENCIA / calcularEstadoChofer.
  // ======================================================================
  export async function cargarOperacionVivo(){
    const fecha = fechaART(0);
    // cargarFallidos() ya NO bloquea el primer pintado (mismo bug/fix que
    // cargarAsistencia(), ver nota ahí) — antes se esperaba junto con
    // asistencia_diaria en un Promise.all, y al ser la consulta más pesada
    // la pantalla tardaba varios segundos en mostrar algo aunque los datos
    // de asistencia ya estuvieran listos. Las alertas/pendientes de acá
    // dependen de stateFallidos.filas, así que se repinta sola cuando
    // termina para sumarlas.
    const { data: filas, error } = await sb.from("asistencia_diaria").select("*").eq("fecha", fecha).order("zona");
    if(error){ console.error("Error cargando Operación en vivo:", error); return; }
    renderOperacionVivo(filas || []);
    cargarFallidos().then(() => renderOperacionVivo(filas || []));
  }

  function renderOperacionVivo(filas){
    const total = filas.length;
    const asistenciaSi = filas.filter(f => f.asiste_soporte).length;
    const palletRetiradoSi = filas.filter(f => f.pallet_retirado_deposito).length;
    const conLlegada = filas.filter(f => f.hora_llegada);
    const fecha = fechaART(0);
    const aTiempo = conLlegada.filter(f => {
      const llegada = horaATimestamp(fecha, f.hora_llegada);
      const turno = horaATimestamp(fecha, f.turno);
      return llegada !== null && turno !== null && llegada <= turno + TOLERANCIA_PUNTUALIDAD_MIN * 60000;
    });
    const pendientesFallidosPorRepartidor = contarFallidosPendientesPorRepartidor();
    const alertas = filas.filter(f => {
      const estado = calcularEstadoChofer(f);
      return estado.color === "rojo" || (pendientesFallidosPorRepartidor.get(claveRepartidorAsistencia(f)) || 0) > 0;
    });

    const tarjetas = [
      { label: "Asistencia confirmada", valor: _fmtPct(_pct(asistenciaSi, total)) },
      { label: "Llegada a tiempo", valor: _fmtPct(_pct(aTiempo.length, conLlegada.length)) },
      { label: "Pallet retirado", valor: _fmtPct(_pct(palletRetiradoSi, total)) },
      { label: "Alertas activas", valor: String(alertas.length) },
    ];
    document.getElementById("kpis-vivo").innerHTML = tarjetas.map(t => `
      <div class="kpi-ruta"><div class="label">${t.label}</div><div class="valor">${t.valor}</div></div>
    `).join("");

    const zonasMap = new Map();
    filas.forEach(f => {
      const zona = f.zona || "Sin zona";
      if(!zonasMap.has(zona)) zonasMap.set(zona, { total: 0, confirmados: 0, palletListo: 0, enRuta: 0, choferes: [] });
      const z = zonasMap.get(zona);
      z.total++;
      if(f.asiste_soporte) z.confirmados++;
      if(f.pallet_listo_deposito) z.palletListo++;
      if(f.pallet_retirado_deposito) z.enRuta++;
      z.choferes.push(f);
    });
    const zonasEl = document.getElementById("zonas-vivo");
    if(!zonasMap.size){
      zonasEl.innerHTML = mensajeEstado(`Sin repartidores cargados para hoy.`);
    } else {
      zonasEl.innerHTML = [...zonasMap.entries()].map(([zona, z]) => `
        <div class="zona-card-vivo">
          <h4>${zona === "Sin zona" ? zona : tituloTexto(zona)}</h4>
          <div class="zona-fila-vivo"><span>Confirmados</span><b>${z.confirmados} / ${z.total}</b></div>
          <div class="zona-fila-vivo"><span>Pallet listo</span><b>${z.palletListo}</b></div>
          <div class="zona-fila-vivo"><span>En ruta</span><b>${z.enRuta}</b></div>
          <div class="zona-choferes-vivo">
            ${z.choferes.map(f => {
              const estado = calcularEstadoChofer(f);
              return `
                <div class="zona-chofer-fila">
                  <div class="zc-fila-arriba">
                    <span class="estado-icono-fila chico ${estado.color}"><i data-lucide="${estado.icono}"></i></span>
                    <span class="zc-nombre">${tituloNombre(f.nombre) || "(sin nombre)"}</span>
                    <span class="zc-dato">${f.tipo_vehiculo ? tituloTexto(f.tipo_vehiculo) : "—"}</span>
                    <span class="zc-dato">${f.turno ? f.turno.slice(0,5) : "—"}</span>
                  </div>
                  <div class="zc-estado-texto ${estado.color}">${estado.label}</div>
                </div>
              `;
            }).join("")}
          </div>
        </div>
      `).join("");
    }

    const alertasEl = document.getElementById("alertas-vivo");
    if(!alertas.length){
      alertasEl.innerHTML = mensajeEstado(`Sin alertas activas por ahora.`);
    } else {
      alertasEl.innerHTML = alertas.map(f => {
        const estado = calcularEstadoChofer(f);
        const nivel = estado.color === "rojo" ? "rojo" : "amarillo";
        const icono = nivel === "rojo" ? "alert-triangle" : "clock";
        return `
          <div class="alerta-item-vivo ${nivel}">
            <i data-lucide="${icono}"></i>
            <span class="nombre-chofer">${tituloNombre(f.nombre) || "(sin nombre)"}</span>&nbsp;— ${estado.label}
          </div>
        `;
      }).join("");
    }
    lucide.createIcons();
  }

  // "Agregar repartidor" en Asistencia: SOLO elige un repartidor que ya
  // existe en el roster (Configuración → Repartidores) — no se puede
  // tipear un nombre nuevo acá. Si el repartidor que necesitás no está en
  // el roster, primero hay que darlo de alta ahí (pedido 2026-11-17: el
  // roster es la única fuente de verdad, nunca un alta manual suelta).
  document.getElementById("btn-agregar-chofer").addEventListener("click", async ()=>{
    const { data: roster, error: errorRoster } = await sb.from("choferes_roster")
      .select("id,nombre,tipo_vehiculo,lightdata_id")
      .eq("activo", true)
      .order("nombre");
    if(errorRoster){ console.error("Error cargando choferes_roster:", errorRoster); await mostrarAviso("No se pudo leer la lista de repartidores."); return; }
    if(!roster || !roster.length){ await mostrarAviso("No hay repartidores activos. Dalos de alta primero en Configuración → Repartidores."); return; }

    const turnosPorChofer = await turnosDelRoster(roster.map(r => r.id));

    // Pedido 2026-12-03/09: un repartidor con más de un turno tiene que
    // poder cargarse turno por turno (ej. ya está la fila de la mañana,
    // falta agregar la de la tarde), cada uno con su propia zona/
    // localidades — cada opción del combo es un PAR repartidor+turno
    // (valor "<id>::<turno>"), no solo el repartidor. El "::" no choca con
    // el formato HH:MM del turno (que tiene un solo ":").
    const yaCargados = new Set(stateAsistencia.filas.map(f => claveRepartidorTurno(f.nombre, f.turno)));
    const opciones = [];
    roster.forEach(r => {
      const turnos = turnosPorChofer.get(r.id) || [];
      if(!turnos.length){
        if(!yaCargados.has(claveRepartidorTurno(r.nombre, null))) opciones.push({ valor: `${r.id}::`, texto: r.nombre });
      } else {
        turnos.forEach(t => {
          if(!yaCargados.has(claveRepartidorTurno(r.nombre, t.turno))) opciones.push({ valor: `${r.id}::${t.turno}`, texto: `${r.nombre} — ${t.turno}` });
        });
      }
    });
    if(!opciones.length){ await mostrarAviso("Todos los repartidores activos (con todos sus turnos) ya están cargados para esta fecha."); return; }

    abrirModalAbm("Agregar repartidor", [
      { clave: "chofer_roster_id", label: "Seleccione Repartidor", tipo: "select", opciones },
    ], {}, async (vals)=>{
      if(!vals.chofer_roster_id){ await mostrarAviso("Elegí un repartidor."); return false; }
      const [idStr, turnoElegido] = vals.chofer_roster_id.split("::");
      const r = roster.find(x => String(x.id) === idStr);
      const turnoInfo = (turnosPorChofer.get(r.id) || []).find(t => t.turno === turnoElegido);
      const fecha = fechaAsistenciaActual();
      const { data, error } = await sb.from("asistencia_diaria")
        .insert({
          fecha, nombre: r.nombre, tipo_vehiculo: r.tipo_vehiculo, turno: turnoElegido || null,
          zona: turnoInfo ? turnoInfo.zona : null, localidades: turnoInfo ? turnoInfo.localidades : null,
          lightdata_id: r.lightdata_id,
        })
        .select()
        .single();
      if(error){
        console.error("Error agregando repartidor:", error);
        await mostrarAviso("No se pudo agregar (¿ya existe ese repartidor para esta fecha y turno?).");
        return false;
      }
      stateAsistencia.filas.push(data);
      renderAsistencia();
    });
  });
