// Fallidos y Cambios (operativo): reemplaza la planilla "Seguimiento Fallidos
// y Devoluciones V2".
// Viene de index.html (Etapa 3b de migración a ES Modules, 2026-11-24).
// Usa el global "lucide" cargado por CDN en index.html.
import { sb } from "../core/supabase.js";
import { formatearFecha, formatearFechaHora, formatearMoneda, tituloTexto, tituloNombre } from "../core/formato.js";
import { mostrarAviso } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico } from "../ui/combos.js";
import { abrirModalAbm } from "../ui/modal-abm.js";
import { fechaART, fechaArtDeIso, limiteDiaART, diaSiguienteStr } from "../core/fechas.js";

  // ======================================================================
  // Fallidos y Cambios — reemplaza la planilla "Seguimiento Fallidos y
  // Devoluciones V2" (ver Sistema_Cambios_Fallidos_Mercadopacks.md).
  // Un paquete fallido/cambio que nadie tocó todavía NO tiene fila en
  // `fallidos_seguimiento` — se calcula al vuelo cruzando `envios`
  // (filtrado por el mapeo de `parametros_fallidos_mapeo`) con esa tabla.
  // Antigüedad = hoy − fecha_mercadopacks (confirmado con el usuario:
  // fecha_estado se mueve con cada cambio de estado y no sirve para medir
  // cuánto tiempo lleva un paquete sin entregar).
  // ======================================================================

  const ESTATUS_LABEL_FALLIDOS = {
    pendiente: "Pendiente",
    devuelto_tienda: "Devuelto a tienda",
    recibido_planta: "Recibido en planta",
    descontar: "Descontar al repartidor",
    cerrado_manual: "Cerrado",
  };

  // Pedido 2026-12-05: "Devuelto a tienda" NO es un estatus elegible a mano
  // — lo pone exclusivamente el flujo de Remitos (abrirConfirmacionRemito,
  // js/pantallas/remitos.js) al generar un remito real, con su
  // remito_detalle correspondiente. Si alguien lo eligiera acá manualmente
  // quedaría un caso marcado "devuelto a tienda" sin ningún remito que lo
  // respalde — y si después se intenta anular ESE remito inexistente (o
  // se audita el historial), no hay de dónde revertirlo.
  function opcionesEstatusManual(incluirPendiente){
    return Object.entries(ESTATUS_LABEL_FALLIDOS)
      .filter(([v]) => v !== "devuelto_tienda" && (incluirPendiente || v !== "pendiente"))
      .map(([valor, texto]) => ({ valor, texto }));
  }

  export const stateFallidos = {
    // modo "repartidor" (default, pedido 2026-11-16): pantalla principal
    // con un repartidor por fila y, al clickear uno, el detalle de sus
    // casos pendientes ordenados por antigüedad. modo "todos": el listado
    // plano de siempre, con los chips Fallido/Cambio para filtrar.
    modo: "repartidor", choferSeleccionado: null, choferSeleccionadoNombre: null, searchRepartidor: "", tipoRepartidor: "todos",
    sortChofer: { key: "diasMax", dir: "desc" },
    // Pedido 2026-12-08 (optimización de carga, doc
    // Optimizacion_Fallidos_y_Cambios.md): el modo "sin filtro = trae todo
    // el historial" (agregado el 2026-12-07) crecía sin límite y hacía más
    // lenta la carga con el tiempo -- el usuario decidió reemplazarlo por
    // un tope fijo de DIAS_MAX_FALLIDOS días (ver más abajo). `diaEspecifico`
    // vacío = usar ese tope (últimos N días); con un valor, se filtra por
    // ESE día puntual (no un rango), igual que antes.
    tipo: "todos", destino: "", estatus: "pendiente", diaEspecifico: "", search: "",
    mapeo: {}, umbrales: { pedir: 2, prioridad: 3, revisar: 5 }, filas: [],
    nombresPorLightdataId: {}, // lightdata_id -> nombre (choferes_roster), ver cargarNombresPorLightdataId()
    lightdataIdPorNombre: {}, // nombre normalizado -> lightdata_id (mapa inverso, mismo origen)
    nombresLightdataPorId: {}, // lightdata_id -> nombre real de LightData (lightdata_usuarios), respaldo cuando el chofer todavía no está vinculado en choferes_roster -- ver nombreRepartidorFallido()
    seleccionados: new Set(), // claves "id_interno::id_seguimiento" para cerrar masivamente (pedido 2026-11-19)
    cargando: false, // true mientras cargarFallidos() espera datos reales (no cacheados) -- ver renderFallidos()
    errorCarga: false, // true si la última carga falló (mapeo vacío por error, o RPC de candidatos) -- ver cargarFallidos()
    cerradosCargados: false, // true cuando la última carga incluyó datos de cerrados (faltantes + seguimiento completo)
    cerradosCount: 0, // count del servidor para el KPI cuando cerrados no están cargados en filas

    // Vista "A descontar" (pedido 2026-12-12) — historial completo, sin
    // tope de días, de casos estatus="descontar" (ver cargarFallidosDescontar()).
    filasDescontar: [], cargandoDescontar: false, errorCargaDescontar: false,
    descontarCargado: false, filtroDescontar: "pendientes",

    // Búsqueda global (pedido 2026-12-12): con 2+ caracteres en
    // buscar-fallidos, se ignora la ventana de 21 días y los filtros de
    // Tipo/Destino/Estatus y se busca en TODO el historial vía RPC
    // (ver buscarFallidosGlobal()). null = sin búsqueda activa.
    resultadoBusqueda: null, buscandoGlobal: false, errorBusquedaGlobal: false,
  };

  // Pedido 2026-12-08: tope fijo de antigüedad cuando no hay día
  // específico elegido (reemplaza el modo "trae todo el historial").
  const DIAS_MAX_FALLIDOS = 21;

  // Lightdata a veces carga el nombre del repartidor con espacios de más
  // (ej. "Fiorella  Souza", doble espacio entre nombre y apellido) —
  // distinto al nombre cargado a mano en el roster/Asistencia. Sin esto,
  // una comparación exacta de texto nunca matchea y el repartidor queda
  // "sin fallidos" aunque sí tenga (bug real 2026-11-18, caso Fiorella
  // Souza). Se usa en TODO cruce entre envios.cadete y
  // choferes_roster/asistencia_diaria.nombre — trim + colapsar espacios,
  // sin tocar mayúsculas/acentos (acá solo es para que matchee, no para
  // mostrarlo).
  export function normEspaciosNombre(s){
    return (s || "").replace(/\s+/g, " ").trim();
  }

  // Como normEspaciosNombre, pero además saca acentos y pasa a minúscula —
  // para cruzar nombres contra el roster cuando chofer_lightdata_id no
  // está disponible (ver claveRepartidorEnvio). Sin esto, diferencias de
  // acentuación entre el Excel de Lightdata y el roster (no diferencias de
  // ortografía real, como "Gonzales" vs "Gonzalez" — eso no se puede
  // resolver acá, es un dato mal cargado) hacen fallar el cruce.
  function normalizarParaMatch(s){
    return (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/\s+/g, " ").trim().toLowerCase();
  }

  // Cruzar repartidores por ID de Lightdata, no por nombre (pedido
  // 2026-11-18, ver lightdata_api_envios.md): `envios.chofer_lightdata_id`
  // se completa con `didcadete` (scripts/vincular_choferes_envios.py), el
  // mismo ID que `lightdata_usuarios.lightdata_id` / `choferes_roster.
  // lightdata_id` / `asistencia_diaria.lightdata_id`. Si todavía no está
  // completado (envíos/asistencias de antes de este cambio, o que el
  // vinculador aún no procesó), cae al nombre normalizado como respaldo —
  // nunca rompe, solo deja de ser 100% confiable para esos casos viejos.
  export function claveRepartidorEnvio(envio){
    if(envio.chofer_lightdata_id != null) return `ld:${envio.chofer_lightdata_id}`;
    // Sin ID todavía (envío viejo que el vinculador no tocó) — antes de
    // caer al nombre crudo como clave (que separa en un grupo aparte a un
    // repartidor que en otras filas SÍ tiene ID, ej. bug real 2026-11-19
    // "Cristian Casenave" apareciendo duplicado en "Por repartidor"), se
    // intenta resolver el ID por nombre normalizado contra el roster.
    const idPorNombre = stateFallidos.lightdataIdPorNombre[normalizarParaMatch(envio.cadete)];
    if(idPorNombre != null) return `ld:${idPorNombre}`;
    return `nombre:${normEspaciosNombre(envio.cadete) || "Sin repartidor"}`;
  }
  export function claveRepartidorAsistencia(f){
    return f.lightdata_id != null
      ? `ld:${f.lightdata_id}`
      : `nombre:${normEspaciosNombre(f.nombre)}`;
  }

  function diasDesde(fechaISO){
    if(!fechaISO) return null;
    const hoy = new Date(fechaART(0) + "T00:00:00Z");
    // fecha_mercadopacks ahora es timestamptz (ver migración
    // 2026-11-23_fecha_mercadopacks_con_hora.sql) — hay que convertir al
    // "día ART" antes de comparar, porque un horario de la noche (ej.
    // 23:50 ART) cae en el día SIGUIENTE en UTC.
    const d = new Date(fechaArtDeIso(fechaISO) + "T00:00:00Z");
    return Math.round((hoy - d) / (24 * 60 * 60 * 1000));
  }

  // `origen` (Directo/ML/TNube/ML TURBO, ver diccionario_de_datos.md) ya es
  // columna propia de `envios` (ver reglas_de_negocio.md, rediseño sin `raw`).
  // `envios_contacto_destinatario(direccion)` es un embed por FK (ver
  // migración 2026-11-19h) — PostgREST lo resuelve solo porque
  // envios_contacto_destinatario.id_interno referencia a envios.id_interno.
  // Sin la policy de esa migración esto devuelve [] en vez de la fila (RLS
  // silenciosa, no error) para cualquiera sin la vista "fallidos". Medido
  // 2026-12-04 con conexión en caliente (misma sesión HTTP reusada, como
  // hace el navegador): el embed NO agrega costo real (~0.4s con o sin él,
  // misma cantidad de filas) — una medición anterior que sugería lo
  // contrario estaba contaminada por el handshake TLS de una conexión
  // nueva en la primera llamada del proceso, no por el embed en sí.
  const COLUMNAS_ENVIO_FALLIDOS = "id_interno,tracking,cliente,localidad,cadete,chofer_lightdata_id,estado,fecha_mercadopacks,logistica_inversa,logistica_inversa_real,observaciones,origen,envios_contacto_destinatario(direccion)";

  // PostgREST (Supabase) corta en 1000 filas por consulta aunque haya más
  // que matchean el filtro — no es un error, se ve como si no hubiera más
  // datos. Bug real 2026-12-04: tanto cargarNombresPorLightdataId (1021
  // filas reales) como la señal de Cambio de cargarFallidos (1201 filas
  // reales) quedaban truncadas en 1000 en silencio. Pagina con .range()
  // hasta traer todo.
  //
  // Pedido 2026-12-05 (3ra vuelta): esto paginaba en SERIE (pedía la
  // página 2 recién después de que volviera la 1), y los 2 casos reales
  // que usan esta función siempre superan las 1000 filas (ver números de
  // arriba) — es decir, HOY esto siempre paga 2 idas y vueltas de red
  // seguidas, aunque la 2da consulta no dependa en nada de la 1ra. Medido
  // con el usuario: la demora persistía aun con las consultas resolviendo
  // rápido cada una por separado — la cantidad de idas y vueltas EN SERIE
  // es lo que pesa, no el tamaño de cada una. Se pide la 2da página en
  // PARALELO con la 1ra desde el arranque (en vez de esperar a ver si la
  // 1ra vino llena) — si total <= 1000, la 2da vuelve vacía y no se nota
  // (mismo costo para el usuario, solo 1 ida y vuelta en paralelo); si
  // hace falta una 3ra (no pasa hoy, pero por las dudas), se seguye
  // pidiendo de a 2 en paralelo hasta que una tanda vuelva corta.
  async function traerTodasLasPaginas(construirQuery){
    const TAMANO_PAGINA = 1000;
    let desde = 0, todas = [], errorFinal = null;
    while(true){
      const [{ data: d0, error: e0 }, { data: d1, error: e1 }] = await Promise.all([
        construirQuery().range(desde, desde + TAMANO_PAGINA - 1),
        construirQuery().range(desde + TAMANO_PAGINA, desde + TAMANO_PAGINA * 2 - 1),
      ]);
      if(e0){ errorFinal = e0; break; }
      todas = todas.concat(d0 || []);
      if(!d0 || d0.length < TAMANO_PAGINA) break; // ni la 1ra vino llena: seguro no hay 2da
      if(e1){ errorFinal = e1; break; }
      todas = todas.concat(d1 || []);
      if(!d1 || d1.length < TAMANO_PAGINA) break; // la 2da no vino llena: no hace falta pedir una 3ra
      desde += TAMANO_PAGINA * 2;
    }
    return { data: todas, error: errorFinal };
  }

  // El Estado de Lightdata NO define un Cambio (describe el paquete NUEVO
  // que se entrega, no si el chofer ya devolvió el producto ORIGINAL) — la
  // señal real está en Logistica Inversa/Observaciones, texto libre sin
  // estandarizar (confirmado con el usuario 2026-11-16). Por eso un Cambio
  // puede entrar a la lista aunque su Estado no sea ninguno de los mapeados
  // (ej. "Entregado" del paquete nuevo, con el original todavía sin volver).
  // Logistica Inversa es texto libre sin estandarizar (ver
  // diccionario_de_datos.md) — además de vacío/null, puede traer
  // literalmente "No"/"NO"/"no" (107 casos reales confirmados 2026-11-19),
  // que significa "no hay logística inversa", no lo contrario. Respaldo
  // SOLO para envíos que todavía no tienen `logistica_inversa_real`
  // calculado (ver abajo) — no usar como fuente principal.
  export function tieneLogisticaInversaReal(valor){
    const v = (valor || "").trim().toLowerCase();
    return v !== "" && v !== "no" && v !== "n/a" && v !== "na";
  }

  // Distinto de tieneLogisticaInversaReal(): acá importa solo el caso
  // explícito ("No"/"N/A"), no el vacío/null (que no es una señal, es
  // simplemente dato faltante y tiene que seguir cayendo en Observaciones
  // como mejor esfuerzo).
  function logisticaInversaDiceNoExplicito(valor){
    const v = (valor || "").trim().toLowerCase();
    return v === "no" || v === "n/a" || v === "na";
  }

  // `envio.logistica_inversa_real` (booleano, completado por
  // vincular_choferes_envios.py contra el filtro real de Lightdata —
  // 0=No/1=Sí/2=Todos, confirmado confiable 2026-11-19, ver
  // lightdata_api_envios.md) normalmente pesa más que el texto libre. Null
  // = todavía no se procesó ese envío con el fix nuevo (histórico o
  // recién publicado) — ahí cae al texto libre como mejor esfuerzo, ya
  // corregido para no contar "No" como señal.
  //
  // Bug real 2026-12-07 (reportado con el tracking 3067, Flia HDC Group):
  // un caso real tenía logistica_inversa_real=true (el filtro de Lightdata
  // lo marcó) pero el campo crudo "Logistica Inversa" decía "No" explícito
  // -- y confirmado con el usuario que NO era un cambio real. Pedido
  // explícito: un "No"/"N/A" EXPLÍCITO en el campo crudo gana siempre,
  // por encima de logistica_inversa_real y de la palabra suelta en
  // Observaciones -- nunca se clasifica como Cambio en ese caso. Exportada
  // (no solo usada acá) porque envios-listado.js arma su propio badge
  // "Logística inversa: Sí/No" en el detalle de un envío con la misma
  // cuenta — tiene que coincidir siempre con lo que dice esta pantalla.
  export function esCambioEnvio(envio){
    if(logisticaInversaDiceNoExplicito(envio.logistica_inversa)) return false;
    return envio.logistica_inversa_real === true
      || (envio.logistica_inversa_real == null && tieneLogisticaInversaReal(envio.logistica_inversa))
      || /cambio/i.test(envio.observaciones || "");
  }

  // Pedido 2026-12-23: caso real (tracking 65355389) -- un envío puede
  // quedar en "En planta de procesamiento" con un chofer ya asignado
  // porque el repartidor lo retiró físicamente pero no lo marcó "en
  // camino" en la app de Lightdata. Antes esto no aparecía en ningún
  // lado de Fallidos y Cambios (no está en parametros_fallidos_mapeo,
  // no es logística inversa, no tiene "cambio" en observaciones) y
  // podía quedar así días sin que nadie lo note. Se agrega como
  // categoría propia ("Estancado"), separada de Fallido/Cambio, con el
  // mismo candidato que usa el RPC (ver fallidos_pantalla_datos).
  function esEstancadoEnPlanta(envio){
    return envio.estado === "En planta de procesamiento" && envio.chofer_lightdata_id != null;
  }

  function determinarTipoDestinoFallido(envio){
    if(esCambioEnvio(envio)) return { tipo: "Cambio", destino: "Devolver a tienda" };
    if(esEstancadoEnPlanta(envio)) return { tipo: "Estancado", destino: "Confirmar con chofer" };
    return stateFallidos.mapeo[envio.estado] || null;
  }

  function alertaDiasFallido(dias){
    const u = stateFallidos.umbrales;
    if(dias === null) return { label: "—", color: "gris" };
    if(dias >= u.revisar) return { label: "Revisar", color: "rojo" };
    if(dias >= u.prioridad) return { label: "Prioridad", color: "naranja" };
    if(dias >= u.pedir) return { label: "Pedir", color: "amarillo" };
    return { label: "Normal", color: "verde" };
  }

  // Pedido 2026-12-07 ("no puede ser que tarde tanto"): `parametros_fallidos_mapeo`
  // y `parametros_alertas_fallidos` son 2 tablas chicas, de configuración,
  // que casi no cambian -- pero `cargarMapeoFallidos()` estaba en el
  // camino CRÍTICO y SERIAL de cada entrada a la pantalla (Query A no
  // puede armarse sin conocer los `estados` del mapeo). Se cachean en
  // memoria durante la sesión: a partir de la 2da vez que se entra a la
  // pantalla, esa ida y vuelta a la red desaparece del camino crítico por
  // completo. Se invalidan solas apenas se guarda algo en Configuración →
  // Fallidos (ver invalidarCache*() más abajo, usadas desde fallidos-config.js).
  let mapeoCacheValido = false;
  let umbralesCacheValido = false;
  export function invalidarCacheMapeoFallidos(){ mapeoCacheValido = false; }
  export function invalidarCacheUmbralesFallidos(){ umbralesCacheValido = false; }

  async function cargarMapeoFallidos(){
    if(mapeoCacheValido) return;
    const { data, error } = await sb.from("parametros_fallidos_mapeo").select("estado,tipo,destino");
    if(error){ console.error("Error cargando parametros_fallidos_mapeo:", error); stateFallidos.mapeo = {}; return; }
    stateFallidos.mapeo = {};
    (data || []).forEach(m => { stateFallidos.mapeo[m.estado] = { tipo: m.tipo, destino: m.destino }; });
    mapeoCacheValido = true;
  }

  async function cargarUmbralesFallidos(){
    if(umbralesCacheValido) return;
    const { data, error } = await sb.from("parametros_alertas_fallidos").select("clave,valor_dias");
    if(error){ console.error("Error cargando parametros_alertas_fallidos:", error); return; }
    (data || []).forEach(u => { if(u.clave in stateFallidos.umbrales) stateFallidos.umbrales[u.clave] = u.valor_dias; });
    umbralesCacheValido = true;
  }

  // Bug real 2026-11-19: `envios.chofer_lightdata_id` se completa en vivo
  // por ID (vincular_choferes_envios.py), pero `envios.cadete` (texto,
  // viene del Excel) puede quedar vacío para esos mismos envíos — "Por
  // repartidor" agrupaba bien por ID (clave `ld:<id>`) pero mostraba
  // "Sin repartidor" para todos, así que varios repartidores DISTINTOS se
  // veían como filas idénticas repetidas en vez de agruparse ni
  // distinguirse. Se resuelve el nombre real por `chofer_lightdata_id`
  // contra el roster como respaldo cuando `cadete` viene vacío.
  // Pedido 2026-12-08 (optimización de carga): antes se re-descargaba TODO
  // el roster (paginado, ~2 idas y vueltas) en cada entrada a la pantalla,
  // sin ningún caché -- el roster cambia poco, así que se cachea por
  // sesión con un TTL de 10 min (mismo estilo que mapeoCacheValido/
  // umbralesCacheValido más arriba, adaptado con expiración en vez de
  // invalidación manual porque acá no hay un ABM que la dispare).
  let rosterCacheExpira = 0;
  const TTL_CACHE_ROSTER_MS = 10 * 60 * 1000;

  export async function cargarNombresPorLightdataId(){
    if(Date.now() < rosterCacheExpira) return;
    const { data, error } = await traerTodasLasPaginas(() =>
      sb.from("choferes_roster").select("nombre,lightdata_id").not("lightdata_id", "is", null)
    );
    if(error){ console.error("Error cargando choferes_roster (nombres por lightdata_id):", error); return; }
    stateFallidos.nombresPorLightdataId = {};
    stateFallidos.lightdataIdPorNombre = {};
    (data || []).forEach(c => {
      stateFallidos.nombresPorLightdataId[c.lightdata_id] = c.nombre;
      stateFallidos.lightdataIdPorNombre[normalizarParaMatch(c.nombre)] = c.lightdata_id;
    });
    rosterCacheExpira = Date.now() + TTL_CACHE_ROSTER_MS;
  }

  // El ID de Lightdata manda sobre el texto de `cadete` (mismo criterio que
  // claveRepartidorEnvio/lightdata_api_envios.md): si hay chofer_lightdata_id,
  // se muestra el nombre del roster para ESE id, aunque el texto de `cadete`
  // diga otra cosa — bug real 2026-11-19: un envío con cadete="Nahuel
  // Gonzalez" pero chofer_lightdata_id=198 era en realidad de Ian Velez (el
  // texto había quedado desactualizado tras una reasignación en Lightdata).
  // Mostrar el texto crudo primero ocultaba ese tipo de error.
  export function nombreRepartidorFallido(envio){
    if(envio.chofer_lightdata_id != null){
      const porId = stateFallidos.nombresPorLightdataId[envio.chofer_lightdata_id];
      if(porId) return porId;
      // Bug real 2026-12-26: un chofer activo en LightData pero todavía
      // sin vincular en choferes_roster (el sincronizador lo dejó
      // pendiente de revisión por choque de nombre con OTRO lightdata_id
      // ya vinculado -- ver sincronizar_lightdata.py/vincular_choferes())
      // caía directo a "Sin repartidor", indistinguible de un envío
      // realmente sin ningún chofer asignado. Se usa lightdata_usuarios
      // (nombre real, siempre sincronizado por id) como respaldo.
      const porIdLightdata = stateFallidos.nombresLightdataPorId[envio.chofer_lightdata_id];
      if(porIdLightdata) return porIdLightdata;
    }
    const nombreCadete = normEspaciosNombre(envio.cadete);
    if(nombreCadete) return nombreCadete;
    return "Sin repartidor";
  }

  // Pedido 2026-12-05 (4ta vuelta): instrumentación temporal — el usuario
  // sigue viendo demora después de 3 rondas de optimización basadas en
  // medición offline (EXPLAIN ANALYZE, diagnósticos aislados), así que en
  // vez de seguir adivinando se mide el camino real dentro del propio
  // navegador del usuario. Abrí la consola (F12 → Console) antes de entrar
  // a "Fallidos y Cambios" y copiá la tabla "cargarFallidos() — tiempos"
  // que aparece ahí — con eso identificamos el paso exacto que pesa en ESTE
  // entorno, en vez de seguir probando a ciegas. Sacar este bloque una vez
  // resuelto (buscar "INSTRUMENTACION_TEMPORAL").
  function medidorTiempos(){
    const t0 = performance.now();
    const marcas = [];
    return {
      marcar(paso){ marcas.push({ paso, ms: Math.round(performance.now() - t0) }); },
      imprimir(){
        console.log("%ccargarFallidos() — tiempos (INSTRUMENTACION_TEMPORAL)", "font-weight:bold;color:#F5B106;");
        console.table(marcas);
      },
    };
  }

  // Arma las filas `{ envio, tipo, destino, duplicado, seguimiento, estatus,
  // dias }` cruzando envíos candidatos con su seguimiento — extraída de
  // cargarFallidos() (pedido 2026-12-12) para que la búsqueda global
  // (buscarFallidosGlobal(), misma forma de datos pero sin ventana de
  // días ni filtros) pueda reusar exactamente la misma lógica de
  // clasificación/reapertura en vez de duplicarla.
  function construirFilasDesde(enviosById, seguimientoPorEnvio, opts = {}){
    const { aplicarDiaDeGracia = true } = opts;
    const filas = [];
    Object.values(enviosById).forEach(envio => {
      const grupo = seguimientoPorEnvio[envio.id_interno] || [];
      const ESTADOS_SIEMPRE_EXCLUIDOS = ["A retirar", "Devuelto al cliente"];
      const clasif = (ESTADOS_SIEMPRE_EXCLUIDOS.includes(envio.estado) && !grupo.length) ? null : determinarTipoDestinoFallido(envio);
      if(!clasif && !grupo.length) return;
      const tipo = clasif ? clasif.tipo : "—";
      const destino = clasif ? clasif.destino : "—";
      const original = grupo.find(s => !s.duplicado) || null;
      const duplicados = grupo.filter(s => s.duplicado);
      const dias = diasDesde(envio.fecha_mercadopacks);

      // Reapertura (pedido 2026-12-10): un caso YA cerrado puede volver a
      // fallar bajo el MISMO id_interno, reasignado a OTRO repartidor --
      // eso sí es una falla nueva real y no puede quedar oculto para
      // siempre solo porque alguna vez se cerró.
      // Bug real 2026-12-10 (1ra vuelta, casos de +20 días reaparecían):
      // usaba fecha_estado vs fecha_cierre, pero fecha_estado se mueve
      // con CUALQUIER actualización remota de Lightdata -- incluidas
      // confirmaciones tardías de algo que ya habíamos resuelto (ej.
      // id_interno 1246235: lo recibimos en planta el 20/11, Lightdata
      // recién marcó "Entregado" el 24/11 -- eso no es una falla nueva,
      // es la entrega real llegando tarde al sistema). No es una señal
      // confiable. La señal real que pidió el usuario: comparar el
      // repartidor (chofer_lightdata_id) que tenía el envío AL MOMENTO
      // DE CERRAR el caso contra el que tiene AHORA -- si cambió, es un
      // reparto nuevo y debe tratarse como una falla nueva.
      // Sin clasif (ej. ya "Entregado") no hay falla nueva: que lo haya
      // entregado otro repartidor es el recorrido normal, no una reapertura.
      const reabierto = !!(clasif && original && original.estatus !== "pendiente"
        && original.chofer_lightdata_id_cierre != null
        && envio.chofer_lightdata_id != null
        && envio.chofer_lightdata_id !== original.chofer_lightdata_id_cierre);
      const estatusEfectivo = (!original || reabierto) ? "pendiente" : original.estatus;

      // Día de gracia (pedido 2026-12-10): un caso recién detectado como
      // pendiente HOY (antigüedad 0, vía fecha_mercadopacks -- NUNCA
      // fecha_estado, que se resetea con cada cambio de estado de
      // Lightdata y ocultaría para siempre un envío que falla día tras
      // día) no genera reclamo todavía -- el repartidor tiene el resto
      // del día para entregarlo o devolverlo. Como fecha_mercadopacks no
      // se mueve con cada cambio de estado, esto se aplica una sola vez
      // por envío (su primer día), nunca se repite.
      if(estatusEfectivo === "pendiente" && dias === 0 && aplicarDiaDeGracia) return;

      const base = (seg, duplicado) => ({
        envio, tipo, destino, duplicado,
        seguimiento: seg,
        estatus: duplicado ? seg.estatus : estatusEfectivo,
        dias,
      });
      filas.push(base(original, false));
      duplicados.forEach(s => filas.push(base(s, true)));
    });
    return filas;
  }

  // Pedido 2026-12-08: TTL simple para no re-pedir todo apenas se vuelve a
  // entrar a la pantalla (salir a otra sección y volver no debería disparar
  // red si no pasó nada). Solo lo usa el punto de entrada por sidebar
  // (index.html, `if(v === "fallidos")`) vía `cargarFallidos({ permitirCache: true })`
  // -- el resto de los llamados (escaneo, cerrar casos, cambios de filtro,
  // asistencia.js) siguen pidiendo datos frescos siempre, sin tocarlos.
  let ultimaCargaFallidos = { ts: 0, clave: "" };
  const TTL_CACHE_FALLIDOS_MS = 60 * 1000;

  export async function cargarFallidos(opts = {}){
    const { permitirCache = false } = opts;
    const incluirCerrados = stateFallidos.estatus === "cerrados";
    const medir = medidorTiempos();
    // Pedido 2026-12-08 (optimización de carga): sin día elegido, tope fijo
    // de DIAS_MAX_FALLIDOS días (reemplaza el modo "trae todo el
    // historial" del 2026-12-07, que crecía sin límite). Con un día
    // elegido, se filtra ESE día completo (medianoche ART a medianoche ART
    // del día siguiente, mismo patrón que ya usa Envíos con
    // limiteDiaART/diaSiguienteStr) -- nunca un `.lte()` contra una fecha
    // pelada, que Postgres interpreta como medianoche UTC (3hs antes que
    // ART) y cortaba datos del día elegido.
    const dia = stateFallidos.diaEspecifico || null;
    const desde = dia ? limiteDiaART(dia) : limiteDiaART(fechaART(-DIAS_MAX_FALLIDOS));
    const hasta = dia ? limiteDiaART(diaSiguienteStr(dia)) : null;
    const desdeCreatedAt = dia ? dia + "T00:00:00Z" : fechaART(-DIAS_MAX_FALLIDOS) + "T00:00:00Z";
    const hastaCreatedAt = dia ? diaSiguienteStr(dia) + "T00:00:00Z" : null;

    const claveVentana = `${dia || ""}|${desde || ""}|${hasta || ""}|${incluirCerrados ? "c" : ""}`;
    if(permitirCache && stateFallidos.filas.length && claveVentana === ultimaCargaFallidos.clave
       && (Date.now() - ultimaCargaFallidos.ts) < TTL_CACHE_FALLIDOS_MS){
      renderFallidos(); // ya hay datos vigentes en memoria -- sin red
      return;
    }

    stateFallidos.seleccionados.clear(); // datos frescos: las filas viejas ya no son válidas
    stateFallidos.cargando = true;
    // Bug real 2026-12-11 (reportado: "entro y veo todo en 0, si vuelvo a
    // entrar ya anda"): nada llamaba a renderFallidos() entre poner
    // cargando=true y que terminen las consultas de red (varios segundos
    // después) -- la pantalla se quedaba con lo que hubiera antes (vacío
    // la primera vez de la sesión), que se ve igual que "0 resultados"
    // aunque en realidad está cargando. El "Cargando…" de
    // renderFallidosPorChofer()/renderTablaFallidos() (líneas de abajo)
    // ya existía, solo nunca se pintaba a tiempo.
    renderFallidos();

    // Pedido 2026-12-11 (optimización definitiva): las ~8 peticiones HTTP
    // paralelas anteriores (mapeo, umbrales, roster paginado ×2, candidatos
    // paginados ×2, seguimiento paginado ×2) se reemplazan por UNA SOLA
    // llamada RPC `fallidos_pantalla_datos` que ejecuta TODO del lado del
    // servidor y devuelve un JSONB con candidatos, seguimiento, mapeo,
    // umbrales y nombres. Beneficios: 1 round-trip en vez de ~8, sin
    // paginación (no pasa por el límite de 1000 filas de PostgREST), sin
    // overhead de RLS repetido (security definer), y los "faltantes"
    // (envíos de casos cerrados sin match) se resuelven dentro de la misma
    // consulta en vez de con idas y vueltas seriales extra.
    const { data, error } = await sb.rpc("fallidos_pantalla_datos", {
      p_desde: desde || null, p_hasta: hasta || null,
      p_desde_seg: desdeCreatedAt || null, p_hasta_seg: hastaCreatedAt || null,
      p_incluir_cerrados: incluirCerrados,
    });
    medir.marcar("RPC resuelta");

    if(error || !data){
      console.error("Error en fallidos_pantalla_datos:", error);
      stateFallidos.filas = [];
      stateFallidos.cargando = false;
      stateFallidos.errorCarga = true;
      renderFallidos();
      medir.imprimir();
      return;
    }

    stateFallidos.mapeo = {};
    (data.mapeo || []).forEach(m => { stateFallidos.mapeo[m.estado] = { tipo: m.tipo, destino: m.destino }; });
    mapeoCacheValido = true;

    (data.umbrales || []).forEach(u => { if(u.clave in stateFallidos.umbrales) stateFallidos.umbrales[u.clave] = u.valor_dias; });
    umbralesCacheValido = true;

    stateFallidos.nombresPorLightdataId = {};
    stateFallidos.lightdataIdPorNombre = {};
    (data.nombres || []).forEach(c => {
      stateFallidos.nombresPorLightdataId[c.lightdata_id] = c.nombre;
      stateFallidos.lightdataIdPorNombre[normalizarParaMatch(c.nombre)] = c.lightdata_id;
    });
    rosterCacheExpira = Date.now() + TTL_CACHE_ROSTER_MS;

    stateFallidos.nombresLightdataPorId = {};
    (data.nombres_lightdata || []).forEach(c => { stateFallidos.nombresLightdataPorId[c.lightdata_id] = c.nombre; });

    const estados = Object.keys(stateFallidos.mapeo);
    if(!estados.length){
      stateFallidos.filas = [];
      stateFallidos.cargando = false;
      stateFallidos.errorCarga = true;
      renderFallidos();
      medir.imprimir();
      return;
    }
    stateFallidos.errorCarga = false;

    stateFallidos.cerradosCargados = incluirCerrados;
    stateFallidos.cerradosCount = data.cerrados_count || 0;

    const candidatos = data.candidatos || [];
    const seguimientoRows = data.seguimiento || [];

    const enviosById = {};
    candidatos.forEach(e => { enviosById[e.id_interno] = e; });

    const seguimientoPorEnvio = {};
    seguimientoRows.forEach(s => {
      (seguimientoPorEnvio[s.id_interno] = seguimientoPorEnvio[s.id_interno] || []).push(s);
    });

    const tAntesCompute = performance.now();
    stateFallidos.filas = construirFilasDesde(enviosById, seguimientoPorEnvio);
    stateFallidos.cargando = false;
    stateFallidos.errorCarga = false;
    ultimaCargaFallidos = { ts: Date.now(), clave: claveVentana };
    renderFallidos();
    medir.marcar(`render listo (compute+DOM: ${Math.round(performance.now() - tAntesCompute)}ms, ${stateFallidos.filas.length} filas)`);
    medir.imprimir();
  }

  // Búsqueda global (pedido 2026-12-12): a diferencia de cargarFallidos()
  // (ventana de DIAS_MAX_FALLIDOS, filtrable por Tipo/Destino/Estatus),
  // esto busca por texto libre en TODO el historial del servidor (RPC
  // fallidos_buscar — tracking/cliente/localidad/cadete/dirección/
  // repartidor/observaciones) y arma filas con la misma lógica
  // (construirFilasDesde) para que la tabla de "Todos" pueda mostrarlas
  // sin duplicar renderTablaFallidos().
  async function buscarFallidosGlobal(texto){
    stateFallidos.buscandoGlobal = true;
    stateFallidos.errorBusquedaGlobal = false;
    renderFallidos();

    const { data, error } = await sb.rpc("fallidos_buscar", { p_texto: texto });
    if(error || !data){
      console.error("Error en fallidos_buscar:", error);
      stateFallidos.resultadoBusqueda = [];
      stateFallidos.buscandoGlobal = false;
      stateFallidos.errorBusquedaGlobal = true;
      renderFallidos();
      return;
    }

    // mapeo/nombres pueden no estar cargados todavía si se busca antes de
    // que termine la carga inicial -- la propia RPC los trae para no
    // depender de ese orden.
    (data.mapeo || []).forEach(m => { stateFallidos.mapeo[m.estado] = { tipo: m.tipo, destino: m.destino }; });
    (data.nombres || []).forEach(c => {
      stateFallidos.nombresPorLightdataId[c.lightdata_id] = c.nombre;
      stateFallidos.lightdataIdPorNombre[normalizarParaMatch(c.nombre)] = c.lightdata_id;
    });

    const enviosById = {};
    (data.candidatos || []).forEach(e => { enviosById[e.id_interno] = e; });
    const seguimientoPorEnvio = {};
    (data.seguimiento || []).forEach(s => {
      (seguimientoPorEnvio[s.id_interno] = seguimientoPorEnvio[s.id_interno] || []).push(s);
    });

    stateFallidos.resultadoBusqueda = construirFilasDesde(enviosById, seguimientoPorEnvio, { aplicarDiaDeGracia: false });
    stateFallidos.buscandoGlobal = false;
    renderFallidos();
  }

  // Vista "A descontar" (pedido 2026-12-12): historial completo (sin tope
  // de días) de casos estatus="descontar" -- ver fallidos_a_descontar().
  async function cargarFallidosDescontar(){
    stateFallidos.cargandoDescontar = true;
    stateFallidos.errorCargaDescontar = false;
    renderFallidos();

    const { data, error } = await sb.rpc("fallidos_a_descontar");
    if(error || !data){
      console.error("Error en fallidos_a_descontar:", error);
      stateFallidos.filasDescontar = [];
      stateFallidos.cargandoDescontar = false;
      stateFallidos.errorCargaDescontar = true;
      renderFallidos();
      return;
    }
    stateFallidos.filasDescontar = data;
    stateFallidos.cargandoDescontar = false;
    stateFallidos.errorCargaDescontar = false;
    stateFallidos.descontarCargado = true;
    renderFallidos();
  }

  function renderTablaFallidosDescontar(){
    const tbody = document.getElementById("tabla-fallidos-descontar");
    let filas = stateFallidos.filasDescontar;
    if(stateFallidos.filtroDescontar === "pendientes") filas = filas.filter(f => !f.liquidado);
    else if(stateFallidos.filtroDescontar === "liquidados") filas = filas.filter(f => f.liquidado);

    if(stateFallidos.cargandoDescontar){
      tbody.innerHTML = `<tr><td colspan="10" class="sin-datos">Cargando…</td></tr>`;
      return;
    }
    if(stateFallidos.errorCargaDescontar){
      tbody.innerHTML = `<tr><td colspan="10" class="sin-datos">No se pudieron cargar los datos. <button type="button" class="btn-secundario-modal btn-reintentar-fallidos-descontar" style="padding:4px 10px;">Reintentar</button></td></tr>`;
      return;
    }
    if(!filas.length){
      tbody.innerHTML = `<tr><td colspan="10" class="sin-datos">Sin casos en este filtro.</td></tr>`;
      return;
    }
    tbody.innerHTML = filas.map(f => {
      const nombre = f.chofer_lightdata_id_cierre != null
        ? (stateFallidos.nombresPorLightdataId[f.chofer_lightdata_id_cierre] || "—")
        : "—";
      // Una vez liquidado el caso queda de solo consulta (pedido
      // explícito del usuario) -- se oculta la edición y "Marcar como
      // liquidado", solo queda "Desmarcar" para corregir un error.
      const acciones = f.liquidado
        ? `<button type="button" class="btn-icono-chico desmarcar-liquidado" data-id-seg="${f.id}" title="Desmarcar como liquidado (vuelve a ser editable)"><i data-lucide="rotate-ccw"></i></button>`
        : `<button type="button" class="btn-icono-chico editar-descontar" data-id-seg="${f.id}" title="Editar monto/observaciones"><i data-lucide="pencil"></i></button>
           <button type="button" class="btn-icono-chico marcar-liquidado" data-id-seg="${f.id}" title="Marcar como liquidado"><i data-lucide="check-circle"></i></button>`;
      return `
      <tr>
        <td class="col-compacta">${f.fecha_cierre ? formatearFecha(f.fecha_cierre) : "—"}</td>
        <td class="col-compacta">${f.tracking || "—"}</td>
        <td>${tituloTexto(f.cliente) || "—"}</td>
        <td>${tituloTexto(f.localidad) || "—"}</td>
        <td class="texto-muted">${f.direccion ? tituloTexto(f.direccion) : "—"}</td>
        <td>${tituloNombre(nombre)}</td>
        <td class="col-compacta">${f.precio_descuento != null ? formatearMoneda(f.precio_descuento) : "—"}</td>
        <td class="texto-muted">${f.observaciones || f.motivo_cierre || "—"}</td>
        <td class="col-compacta">${f.liquidado ? '<span class="badge verde">Liquidado</span>' : '<span class="badge amarillo">Pendiente</span>'}</td>
        <td class="col-opciones">${acciones}</td>
      </tr>`;
    }).join("");
    lucide.createIcons();
  }

  async function marcarLiquidadoDescontar(idSeg, liquidado){
    const fila = stateFallidos.filasDescontar.find(f => String(f.id) === String(idSeg));
    if(!fila) return;
    // Valor real al momento de marcar (nunca recalculado después) --
    // mismo criterio que hora_llegada en Colectas.
    const payload = { liquidado, liquidado_en: liquidado ? new Date().toISOString() : null };
    const anterior = { liquidado: fila.liquidado, liquidado_en: fila.liquidado_en };
    Object.assign(fila, payload);
    renderTablaFallidosDescontar();
    const { error } = await sb.from("fallidos_seguimiento").update(payload).eq("id", idSeg);
    if(error){
      console.error("Error marcando liquidado:", error);
      Object.assign(fila, anterior);
      renderTablaFallidosDescontar();
      await mostrarAviso("No se pudo guardar.");
    }
  }

  function abrirEdicionDescontar(idSeg){
    const fila = stateFallidos.filasDescontar.find(f => String(f.id) === String(idSeg));
    if(!fila) return;
    abrirModalAbm(`Caso a descontar: ${fila.tracking || fila.id_interno}`, [
      { clave: "precio_descuento", label: "Precio a descontar", tipo: "number" },
      { clave: "observaciones", label: "Observaciones", tipo: "texto" },
    ], fila, async (vals)=>{
      const payload = {
        precio_descuento: vals.precio_descuento ? Number(vals.precio_descuento) : null,
        observaciones: vals.observaciones || null,
      };
      const { error } = await sb.from("fallidos_seguimiento").update(payload).eq("id", fila.id);
      if(error){ console.error(error); await mostrarAviso("No se pudo guardar."); return false; }
      Object.assign(fila, payload);
      renderTablaFallidosDescontar();
      cargarFallidos(); // el monto también se ve en "Por Envíos"/detalle -- reconciliación en segundo plano.
    });
  }

  crearComboGenerico("combo-filtro-descontar", (valor)=>{
    stateFallidos.filtroDescontar = valor;
    renderTablaFallidosDescontar();
  });
  document.getElementById("tabla-fallidos-descontar").addEventListener("click", (e)=>{
    const btnEditar = e.target.closest(".editar-descontar");
    if(btnEditar){ abrirEdicionDescontar(btnEditar.dataset.idSeg); return; }
    const btnMarcar = e.target.closest(".marcar-liquidado");
    if(btnMarcar){ marcarLiquidadoDescontar(btnMarcar.dataset.idSeg, true); return; }
    const btnDesmarcar = e.target.closest(".desmarcar-liquidado");
    if(btnDesmarcar){ marcarLiquidadoDescontar(btnDesmarcar.dataset.idSeg, false); return; }
  });

  function renderKpisFallidos(filas){
    const u = stateFallidos.umbrales;
    const pendientes = filas.filter(f => f.estatus === "pendiente");
    const urgentes = pendientes.filter(f => f.dias !== null && f.dias >= u.prioridad);
    const cerradosCount = stateFallidos.cerradosCargados
      ? filas.filter(f => f.estatus !== "pendiente").length
      : stateFallidos.cerradosCount;
    const tarjetas = [
      { label: "Pendientes", valor: pendientes.length },
      { label: "Urgentes (Prioridad + Revisar)", valor: urgentes.length },
      { label: "Cerrados en este rango", valor: cerradosCount },
    ];
    document.getElementById("mini-kpis-fallidos").innerHTML = tarjetas.map(t => `
      <div class="kpi-ruta"><div class="label">${t.label}</div><div class="valor">${t.valor}</div></div>
    `).join("");
  }

  // Resumen por repartidor para el modo "Por repartidor" — solo casos
  // pendientes (un repartidor ya no tiene nada "para rendir" una vez
  // cerrado el caso), agrupados por chofer, ordenados por el caso más
  // antiguo de cada uno (el repartidor con el caso más urgente va primero).
  function renderFallidosPorChofer(){
    const pendientes = stateFallidos.filas.filter(f => f.estatus === "pendiente");
    const porChofer = {};
    pendientes.forEach(f => {
      const clave = claveRepartidorEnvio(f.envio);
      const nombre = nombreRepartidorFallido(f.envio);
      const g = porChofer[clave] || (porChofer[clave] = { clave, nombre, fallidos: 0, cambios: 0, diasMax: 0 });
      if(f.tipo === "Cambio") g.cambios++; else g.fallidos++;
      if(f.dias !== null && f.dias > g.diasMax) g.diasMax = f.dias;
    });
    let grupos = Object.values(porChofer).map(g => ({ ...g, total: g.fallidos + g.cambios }));

    if(stateFallidos.tipoRepartidor === "Fallido") grupos = grupos.filter(g => g.fallidos > 0);
    else if(stateFallidos.tipoRepartidor === "Cambio") grupos = grupos.filter(g => g.cambios > 0);

    const q = stateFallidos.searchRepartidor;
    if(q) grupos = grupos.filter(g => g.nombre.toLowerCase().includes(q));

    const { key, dir } = stateFallidos.sortChofer;
    document.querySelectorAll("#fallidos-chofer-lista-card th.ordenable").forEach(th=>{
      const flecha = th.querySelector(".flecha");
      if(th.dataset.sort === key){ flecha.textContent = dir === "asc" ? "▲" : "▼"; flecha.classList.add("activa"); }
      else { flecha.textContent = "↕"; flecha.classList.remove("activa"); }
    });
    const mul = dir === "asc" ? 1 : -1;
    grupos.sort((a, b) => {
      const va = a[key], vb = b[key];
      if(typeof va === "string") return va.localeCompare(vb) * mul;
      return (va - vb) * mul;
    });

    const tbody = document.getElementById("tabla-fallidos-por-chofer");
    if(!grupos.length){
      // Pedido 2026-12-08 (Paso 7 de la optimización): mientras `cargarFallidos()`
      // todavía no trajo datos reales, nunca mostrar "Sin casos" -- se vería
      // como que no hay nada cuando en realidad se está cargando.
      tbody.innerHTML = `<tr><td colspan="5" class="sin-datos">${textoEstadoVacioFallidos("Sin casos pendientes.")}</td></tr>`;
      return;
    }
    tbody.innerHTML = grupos.map(g => {
      const alerta = alertaDiasFallido(g.diasMax);
      return `
      <tr class="fila-clicable" data-chofer="${g.clave.replace(/"/g, "&quot;")}" data-chofer-nombre="${g.nombre.replace(/"/g, "&quot;")}">
        <td>${tituloNombre(g.nombre)}</td>
        <td>${g.fallidos}</td>
        <td>${g.cambios}</td>
        <td>${g.total}</td>
        <td><span class="badge ${alerta.color}">${g.diasMax} d · ${alerta.label}</span></td>
      </tr>`;
    }).join("");
  }

  // Muestra/oculta las tarjetas según el modo actual y si hay un
  // repartidor seleccionado — ver stateFallidos.modo/choferSeleccionado.
  // El detalle por repartidor es un MODAL aparte (pedido 2026-11-18: antes
  // reusaba la misma tarjeta/tabla que "Todos", cambiando de pantalla y
  // mezclando el estado de los filtros de una vista con la otra). Ahora
  // "Por repartidor"/"Todos" son las dos únicas pantallas de esta vista;
  // el detalle de un repartidor se abre arriba de la que esté activa, sin
  // tocarla, y al cerrarlo se vuelve exactamente a donde se estaba.
  function aplicarModoFallidos(){
    const enRepartidor = stateFallidos.modo === "repartidor";
    const enDescontar = stateFallidos.modo === "descontar";
    const detalle = enRepartidor && !!stateFallidos.choferSeleccionado;
    document.getElementById("fallidos-chofer-lista-card").hidden = !enRepartidor;
    document.getElementById("fallidos-card-principal").hidden = enRepartidor || enDescontar;
    document.getElementById("fallidos-card-descontar").hidden = !enDescontar;
    const yaEstabaAbierto = !document.getElementById("modal-detalle-fallidos").hidden;
    document.getElementById("modal-detalle-fallidos").hidden = !detalle;
    if(detalle){
      document.getElementById("modal-fallidos-titulo").textContent = stateFallidos.choferSeleccionadoNombre || stateFallidos.choferSeleccionado;
      // Si se acaba de ABRIR (no estaba abierto antes) limpia el feedback y
      // el input del escaneo anterior — si no, al entrar a otro repartidor
      // quedaba pegado el resultado ("✓ tracking → Recibido en planta") del
      // último escaneo hecho en el repartidor anterior (bug 2026-11-18).
      if(!yaEstabaAbierto){
        document.getElementById("fallidos-scan-feedback").textContent = "";
        document.getElementById("fallidos-scan-input").value = "";
      }
      document.getElementById("fallidos-scan-input").focus();
    }
  }

  function cerrarDetalleFallidosRepartidor(){
    stateFallidos.choferSeleccionado = null;
    renderFallidos(); // no solo aplicarModoFallidos(): "Por repartidor" tiene
    // que refrescar sus conteos/pendientes con lo que se gestionó adentro
    // del modal (bug 2026-11-18: quedaba desactualizado hasta F5).
  }
  document.getElementById("modal-fallidos-cerrar").addEventListener("click", cerrarDetalleFallidosRepartidor);
  document.getElementById("modal-detalle-fallidos").addEventListener("click", (e)=>{
    if(e.target.id === "modal-detalle-fallidos") cerrarDetalleFallidosRepartidor();
  });

  // Escaneo por pistola QR/código de barras en el detalle de un repartidor
  // (pedido 2026-11-18): misma lógica de extracción de ID que ya usa el
  // sector de Picking (Google Apps Script) — el código trae un payload
  // tipo JSON con "did" (envío Directo, matchea contra id_interno) o
  // "tracking_number"/"id" (Mercadolibre, matchea contra tracking). Al
  // encontrar el pendiente correspondiente, lo marca "Recibido en planta"
  // sin abrir el modal, para procesar varios paquetes seguidos rápido.
  function extraerIdDeCodigoEscaneado(raw){
    const matchDid = raw.match(/(?:^|[^a-zA-Z0-9_])"?did"?\s*:\s*"([^"{}\n\r]+)"/i);
    const matchTracking = raw.match(/(?:^|[^a-zA-Z0-9_])"?tracking_number"?\s*:\s*"([^"{}\n\r]+)"/i);
    const matchId = raw.match(/(?:^|[^a-zA-Z0-9_])"?[iï]d"?\s*:\s*"([^"{}\n\r]+)"/i);
    if(matchDid) return { valor: matchDid[1].trim(), campo: "id_interno" };
    if(matchTracking) return { valor: matchTracking[1].trim(), campo: "tracking" };
    if(matchId) return { valor: matchId[1].trim(), campo: "tracking" };
    return null;
  }

  // Pedido 2026-12-07: el mismo escaneo que ya existía adentro del detalle
  // de un repartidor (acotado a SUS pendientes) hacía falta también en
  // "Por Envíos" (acotado a TODOS los pendientes) — a veces no se sabe de
  // entrada quién es el repartidor y es más rápido escanear el paquete que
  // buscarlo a mano. `pendientes`/`feedbackId`/`inputId`/`sinMatchMensaje`
  // generalizan la función para que ambos lugares compartan la misma
  // lógica (extracción de código, guardado optimista, reconciliación) sin
  // duplicarla.
  async function procesarEscaneoFallido(raw, { pendientes, feedbackId, inputId, sinMatchMensaje }){
    const feedback = document.getElementById(feedbackId);
    const extraido = extraerIdDeCodigoEscaneado(raw);
    if(!extraido){
      feedback.style.color = "#c0392b";
      feedback.textContent = `Código no reconocido: "${raw.slice(0, 40)}"`;
      return;
    }
    const fila = pendientes.find(f => String(f.envio[extraido.campo] || "").trim() === extraido.valor);
    if(!fila){
      feedback.style.color = "#c0392b";
      feedback.textContent = sinMatchMensaje(extraido.valor);
      return;
    }
    const payload = {
      estatus: "recibido_planta",
      precio_descuento: fila.seguimiento ? fila.seguimiento.precio_descuento : null,
      motivo_cierre: fila.seguimiento ? fila.seguimiento.motivo_cierre : null,
      observaciones: fila.seguimiento ? fila.seguimiento.observaciones : null,
      fecha_cierre: fechaART(0),
      chofer_lightdata_id_cierre: fila.envio.chofer_lightdata_id,
    };

    // Pedido 2026-12-05 (4ta vuelta): acá era donde más se sentía la demora
    // — escanear un paquete disparaba `cargarFallidos()` ENTERO (reconsulta
    // TODO: mapeo, ~1600 envíos, ~900 fallidos_seguimiento, ~1000
    // repartidores, reclasifica todo en JS) solo para hacer desaparecer
    // UNA fila. Se actualiza el estado local YA (optimista — la fila
    // desaparece de pendientes al instante) y la recarga completa de abajo
    // corre en segundo plano, solo para traer el id real del insert y
    // mantener todo consistente con el servidor, sin bloquear el feedback.
    // Si falla el guardado, se revierte el estado local.
    const estatusAnterior = fila.estatus;
    const seguimientoAnterior = fila.seguimiento;
    fila.estatus = payload.estatus;
    if(fila.seguimiento) Object.assign(fila.seguimiento, payload);
    renderFallidos();

    let error;
    if(seguimientoAnterior){
      ({ error } = await sb.from("fallidos_seguimiento").update(payload).eq("id", seguimientoAnterior.id));
    } else {
      const { data, error: errIns } = await sb.from("fallidos_seguimiento")
        .insert({ id_interno: fila.envio.id_interno, duplicado: fila.duplicado, ...payload })
        .select().single();
      error = errIns;
      if(!error) fila.seguimiento = data;
    }
    if(error){
      console.error("Error marcando recibido en planta por escaneo:", error);
      fila.estatus = estatusAnterior;
      fila.seguimiento = seguimientoAnterior;
      renderFallidos();
      feedback.style.color = "#c0392b";
      feedback.textContent = "No se pudo guardar.";
      return;
    }
    feedback.style.color = "#1e7e3c";
    feedback.textContent = `✓ ${fila.envio.tracking || fila.envio.id_interno} → Recibido en planta.`;
    cargarFallidos(); // reconciliación en segundo plano, no bloquea el feedback
    document.getElementById(inputId).focus();
  }

  document.getElementById("fallidos-scan-input").addEventListener("keydown", (e)=>{
    if(e.key !== "Enter") return;
    e.preventDefault();
    const valor = e.target.value.trim();
    e.target.value = "";
    if(!valor) return;
    const pendientesRepa = stateFallidos.filas.filter(f =>
      claveRepartidorEnvio(f.envio) === stateFallidos.choferSeleccionado && f.estatus === "pendiente"
    );
    procesarEscaneoFallido(valor, {
      pendientes: pendientesRepa, feedbackId: "fallidos-scan-feedback", inputId: "fallidos-scan-input",
      sinMatchMensaje: (v) => `No se encontró "${v}" entre los pendientes de este repartidor.`,
    });
  });

  document.getElementById("fallidos-scan-todos-input").addEventListener("keydown", (e)=>{
    if(e.key !== "Enter") return;
    e.preventDefault();
    const valor = e.target.value.trim();
    e.target.value = "";
    if(!valor) return;
    const pendientes = stateFallidos.filas.filter(f => f.estatus === "pendiente");
    procesarEscaneoFallido(valor, {
      pendientes, feedbackId: "fallidos-scan-todos-feedback", inputId: "fallidos-scan-todos-input",
      sinMatchMensaje: (v) => `No se encontró "${v}" entre los pendientes.`,
    });
  });

  // La dirección vive en envios_contacto_destinatario (separada de envios
  // a propósito, ver reglas_de_negocio.md). Dos formas posibles según de
  // dónde salió el envío: embed por FK de PostgREST (Query C, ver
  // COLUMNAS_ENVIO_FALLIDOS — objeto anidado o null) o columna plana
  // `direccion` (RPC fallidos_envios_candidatos, que hace el join en SQL
  // y devuelve la columna directa, no un objeto anidado).
  export function direccionDe(envio){
    if(typeof envio.direccion === "string") return envio.direccion ? tituloTexto(envio.direccion) : "—";
    const c = envio.envios_contacto_destinatario;
    const fila = Array.isArray(c) ? c[0] : c;
    return (fila && fila.direccion) ? tituloTexto(fila.direccion) : "—";
  }

  // Cordón resuelto por Localidad+CP (pedido 2026-11-23) — reemplaza a la
  // "Zona" cruda de Lightdata en pantalla. Embed por FK (envios.cordon_id
  // -> parametros_cordones), mismo patrón que direccionDe() de arriba.
  // null = todavía sin clasificar (ver pantalla de Localidades).
  export function cordonDe(envio){
    const c = envio.parametros_cordones;
    const fila = Array.isArray(c) ? c[0] : c;
    return (fila && fila.nombre) ? fila.nombre : null;
  }

  // Mismo criterio en las 2 tablas (por repartidor y "Todos"/detalle):
  // "Cargando…" mientras se espera, aviso + botón "Reintentar" si la
  // última carga falló (ver stateFallidos.errorCarga en cargarFallidos()),
  // nunca mostrar "Sin casos" como si fuera un dato real en esos 2 casos
  // (CLAUDE.md §4).
  function textoEstadoVacioFallidos(textoVacioReal, opts = {}){
    const { cargando = stateFallidos.cargando, error = stateFallidos.errorCarga, retryClass = "btn-reintentar-fallidos" } = opts;
    if(cargando) return "Cargando…";
    if(error) return `No se pudieron cargar los datos. <button type="button" class="btn-secundario-modal ${retryClass}" style="padding:4px 10px;">Reintentar</button>`;
    return textoVacioReal;
  }

  document.addEventListener("click", (e)=>{
    if(e.target.closest(".btn-reintentar-fallidos")) cargarFallidos({ permitirCache: false });
    if(e.target.closest(".btn-reintentar-fallidos-busqueda")) buscarFallidosGlobal(stateFallidos.search);
    if(e.target.closest(".btn-reintentar-fallidos-descontar")) cargarFallidosDescontar();
  });

  function claveSeleccionFallido(f){
    return `${f.envio.id_interno}::${f.seguimiento ? f.seguimiento.id : ""}`;
  }

  // Arma las filas de la tabla de Fallidos — compartida entre "Todos"
  // (#tabla-fallidos) y el modal de detalle por repartidor
  // (#tabla-fallidos-detalle, sin columna Repartidor porque ya está en el
  // título del modal). `colspanVacio` tiene que matchear la cantidad de
  // columnas de cada thead (15 en Todos, 14 en el modal — cuentan el
  // checkbox de selección y Dirección, agregados 2026-11-19).
  function renderTablaFallidos(filas, tbodyId, { incluirRepartidor, colspanVacio, checkTodosId, btnCerrarId, countId, textoVacio }){
    const tbody = document.getElementById(tbodyId);
    if(!filas.length){
      tbody.innerHTML = `<tr><td colspan="${colspanVacio}" class="sin-datos">${textoVacio || textoEstadoVacioFallidos("Sin casos en este filtro.")}</td></tr>`;
      actualizarToolbarSeleccionFallidos([], checkTodosId, btnCerrarId, countId);
      return;
    }
    tbody.innerHTML = filas.map(f => {
      const alerta = alertaDiasFallido(f.dias);
      const idSeg = f.seguimiento ? f.seguimiento.id : "";
      const idInterno = f.envio.id_interno;
      const origen = f.envio.origen || "—";
      const clave = claveSeleccionFallido(f);
      return `
      <tr>
        <td class="col-compacta" style="text-align:center;"><input type="checkbox" class="check-fila-fallido" data-clave="${clave}" ${stateFallidos.seleccionados.has(clave) ? "checked" : ""} /></td>
        <td class="col-compacta"><span class="badge ${alerta.color}">${f.dias === null ? "—" : f.dias + " d"} · ${alerta.label}</span></td>
        <td class="col-compacta">${formatearFechaHora(f.envio.fecha_mercadopacks)}</td>
        <td class="col-compacta">${f.envio.tracking || "—"}</td>
        <td>${tituloTexto(f.envio.cliente) || "—"}</td>
        <td>${tituloTexto(f.envio.localidad) || "—"}</td>
        <td class="texto-muted">${direccionDe(f.envio)}</td>
        ${incluirRepartidor ? `<td>${tituloNombre(nombreRepartidorFallido(f.envio))}</td>` : ""}
        <td class="col-compacta">${tituloTexto(origen)}</td>
        <td>${tituloTexto(f.envio.estado) || "—"}${f.duplicado ? ' <span class="badge gris">Duplicado</span>' : ""}</td>
        <td class="col-compacta">${f.tipo}</td>
        <td class="col-compacta">${f.destino}</td>
        <td class="col-compacta"><span class="badge ${f.estatus === "pendiente" ? "amarillo" : "verde"}">${ESTATUS_LABEL_FALLIDOS[f.estatus]}</span></td>
        <td class="texto-muted">${(f.seguimiento && f.seguimiento.observaciones) || "—"}</td>
        <td class="col-opciones">
          <button type="button" class="btn-icono-chico editar" data-id-interno="${idInterno}" data-id-seg="${idSeg}" title="Cambiar estatus"><i data-lucide="pencil"></i></button>
        </td>
      </tr>`;
    }).join("");
    lucide.createIcons();
    actualizarToolbarSeleccionFallidos(filas.map(claveSeleccionFallido), checkTodosId, btnCerrarId, countId);
  }

  // Selección masiva para cerrar varios casos de una (pedido 2026-11-19).
  // `stateFallidos.seleccionados` es compartido entre "Todos" y el modal
  // de detalle, pero cada tabla solo ve/controla las claves que tiene
  // renderizadas en ESE momento (`claves` acá abajo) — así alternar entre
  // pantallas no arrastra selecciones de una tabla a los controles de la
  // otra por error.
  function actualizarToolbarSeleccionFallidos(claves, checkTodosId, btnCerrarId, countId){
    if(!checkTodosId) return; // compatibilidad: llamada sin toolbar (no debería pasar, pero no rompe)
    const seleccionadosEnVista = claves.filter(c => stateFallidos.seleccionados.has(c));
    const checkTodos = document.getElementById(checkTodosId);
    const btn = document.getElementById(btnCerrarId);
    const count = document.getElementById(countId);
    if(checkTodos){
      checkTodos.checked = claves.length > 0 && seleccionadosEnVista.length === claves.length;
      checkTodos.indeterminate = seleccionadosEnVista.length > 0 && seleccionadosEnVista.length < claves.length;
      checkTodos.onchange = () => {
        if(checkTodos.checked) claves.forEach(c => stateFallidos.seleccionados.add(c));
        else claves.forEach(c => stateFallidos.seleccionados.delete(c));
        renderFallidos();
      };
    }
    if(btn) btn.hidden = seleccionadosEnVista.length === 0;
    if(count) count.textContent = seleccionadosEnVista.length;
  }

  function wireSeleccionFilaFallidos(tbodyId, checkTodosId, btnCerrarId, countId){
    document.getElementById(tbodyId).addEventListener("change", (e)=>{
      const check = e.target.closest(".check-fila-fallido");
      if(!check) return;
      const clave = check.dataset.clave;
      if(check.checked) stateFallidos.seleccionados.add(clave);
      else stateFallidos.seleccionados.delete(clave);
      const claves = [...document.getElementById(tbodyId).querySelectorAll(".check-fila-fallido")].map(c => c.dataset.clave);
      actualizarToolbarSeleccionFallidos(claves, checkTodosId, btnCerrarId, countId);
    });
  }
  wireSeleccionFilaFallidos("tabla-fallidos", "check-todos-fallidos", "btn-cerrar-seleccionados-fallidos", "fallidos-seleccionados-count");
  wireSeleccionFilaFallidos("tabla-fallidos-detalle", "check-todos-fallidos-detalle", "btn-cerrar-seleccionados-fallidos-detalle", "fallidos-detalle-seleccionados-count");

  async function cerrarCasosSeleccionados(claves){
    if(!claves.length) return;
    abrirModalAbm(`Cerrar ${claves.length} caso(s) seleccionados`, [
      { clave: "estatus", label: "Estatus", tipo: "select", opciones: opcionesEstatusManual(false) },
      { clave: "precio_descuento", label: "Precio a descontar", tipo: "number", mostrarSi: (v) => v.estatus === "descontar" },
      { clave: "observaciones", label: "Observaciones", tipo: "texto" },
    ], { estatus: "cerrado_manual" }, async (vals)=>{
      if(!vals.estatus || vals.estatus === "pendiente"){ await mostrarAviso("Elegí un estatus para cerrar los casos."); return false; }
      const payload = {
        estatus: vals.estatus,
        precio_descuento: vals.precio_descuento ? Number(vals.precio_descuento) : null,
        observaciones: vals.observaciones || null,
        fecha_cierre: fechaART(0),
      };
      // Pedido 2026-12-05 (4ta vuelta): esto guardaba de a UNO, en serie —
      // cerrar 20 casos tildados eran 20 idas y vueltas de red seguidas
      // antes de que la fila desapareciera. Se actualiza el estado local YA
      // (optimista, desaparecen de pendientes al instante) y los guardados
      // reales van todos en PARALELO (no uno por uno); `cargarFallidos()`
      // de abajo sigue siendo la reconciliación en segundo plano (ya no
      // bloqueaba el cierre del modal, pero antes SÍ bloqueaba que las
      // filas desaparecieran de la pantalla hasta que esa recarga pesada
      // terminara).
      const filas = claves.map(clave=>{
        const [idInterno, idSeg] = clave.split("::");
        return { clave, idInterno, idSeg, fila: stateFallidos.filas.find(f => f.envio.id_interno === idInterno && (f.seguimiento ? f.seguimiento.id : "") === idSeg) };
      });
      filas.forEach(({ fila })=>{
        if(!fila) return;
        fila.estatus = payload.estatus;
        if(fila.seguimiento) Object.assign(fila.seguimiento, payload, { chofer_lightdata_id_cierre: fila.envio.chofer_lightdata_id });
      });
      stateFallidos.seleccionados.clear();
      renderFallidos();

      await Promise.all(filas.map(async ({ idInterno, fila })=>{
        const payloadFila = { ...payload, chofer_lightdata_id_cierre: fila ? fila.envio.chofer_lightdata_id : null };
        if(fila && fila.seguimiento && fila.seguimiento.id){
          const { error } = await sb.from("fallidos_seguimiento").update(payloadFila).eq("id", fila.seguimiento.id);
          if(error) console.error("Error cerrando caso (update):", error);
        } else {
          const { error } = await sb.from("fallidos_seguimiento").insert({ id_interno: idInterno, duplicado: false, ...payloadFila });
          if(error) console.error("Error cerrando caso (insert):", error);
        }
      }));
      cargarFallidos();
    });
  }
  document.getElementById("btn-cerrar-seleccionados-fallidos").addEventListener("click", ()=>{
    const claves = [...document.getElementById("tabla-fallidos").querySelectorAll(".check-fila-fallido:checked")].map(c => c.dataset.clave);
    cerrarCasosSeleccionados(claves);
  });
  document.getElementById("btn-cerrar-seleccionados-fallidos-detalle").addEventListener("click", ()=>{
    const claves = [...document.getElementById("tabla-fallidos-detalle").querySelectorAll(".check-fila-fallido:checked")].map(c => c.dataset.clave);
    cerrarCasosSeleccionados(claves);
  });

  function renderFallidos(){
    aplicarModoFallidos();
    if(stateFallidos.modo === "repartidor" && !stateFallidos.choferSeleccionado){
      renderKpisFallidos(stateFallidos.filas);
      renderFallidosPorChofer();
      return;
    }

    if(stateFallidos.modo === "repartidor" && stateFallidos.choferSeleccionado){
      // Modal de detalle: siempre los pendientes del repartidor elegido,
      // sin los filtros de Tipo/Destino/Estatus/Búsqueda de "Todos" (son
      // pantallas separadas, no comparten estado).
      let filas = stateFallidos.filas.filter(f =>
        claveRepartidorEnvio(f.envio) === stateFallidos.choferSeleccionado && f.estatus === "pendiente"
      );
      filas = [...filas].sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));
      renderKpisFallidos(stateFallidos.filas);
      renderTablaFallidos(filas, "tabla-fallidos-detalle", { incluirRepartidor: false, colspanVacio: 14, checkTodosId: "check-todos-fallidos-detalle", btnCerrarId: "btn-cerrar-seleccionados-fallidos-detalle", countId: "fallidos-detalle-seleccionados-count" });
      return;
    }

    if(stateFallidos.modo === "descontar"){
      renderKpisFallidos(stateFallidos.filas);
      renderTablaFallidosDescontar();
      return;
    }

    // modo "todos"
    renderKpisFallidos(stateFallidos.filas);

    // Pedido 2026-12-12: con una búsqueda activa (2+ caracteres), se ignora
    // la ventana de 21 días -- los resultados vienen de fallidos_buscar()
    // (ver buscarFallidosGlobal()), que ya busca en TODO el historial del
    // servidor. Pedido 2026-12-30: los filtros de Tipo/Destino/Estatus SÍ
    // se siguen aplicando sobre esos resultados (antes se ignoraban del
    // todo -- bug real: buscar "pendientes" de un repartidor mezclaba
    // entregas ya cerradas de otros casos con el mismo texto, ej. otro
    // repartidor con el mismo apellido).
    const infoBusqueda = document.getElementById("fallidos-busqueda-info");
    const textoBuscado = stateFallidos.search;
    if(textoBuscado.length >= 2){
      infoBusqueda.hidden = false;
      infoBusqueda.textContent = stateFallidos.buscandoGlobal
        ? `Buscando "${textoBuscado}" en todo el historial…`
        : `Mostrando resultados de "${textoBuscado}" en todo el historial (ignorando la ventana de 21 días).`;
      let filas = [...(stateFallidos.resultadoBusqueda || [])];
      if(stateFallidos.tipo !== "todos") filas = filas.filter(f => f.tipo === stateFallidos.tipo);
      if(stateFallidos.destino) filas = filas.filter(f => f.destino === stateFallidos.destino);
      if(stateFallidos.estatus === "pendiente") filas = filas.filter(f => f.estatus === "pendiente");
      else if(stateFallidos.estatus === "cerrados") filas = filas.filter(f => f.estatus !== "pendiente");
      filas = filas.sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));
      renderTablaFallidos(filas, "tabla-fallidos", {
        incluirRepartidor: true, colspanVacio: 15,
        checkTodosId: "check-todos-fallidos", btnCerrarId: "btn-cerrar-seleccionados-fallidos", countId: "fallidos-seleccionados-count",
        textoVacio: textoEstadoVacioFallidos("Sin resultados para esta búsqueda en todo el historial.", {
          cargando: stateFallidos.buscandoGlobal, error: stateFallidos.errorBusquedaGlobal, retryClass: "btn-reintentar-fallidos-busqueda",
        }),
      });
      return;
    }
    infoBusqueda.hidden = true;

    let filas = stateFallidos.filas;
    if(stateFallidos.tipo !== "todos") filas = filas.filter(f => f.tipo === stateFallidos.tipo);
    if(stateFallidos.destino) filas = filas.filter(f => f.destino === stateFallidos.destino);
    if(stateFallidos.estatus === "pendiente") filas = filas.filter(f => f.estatus === "pendiente");
    else if(stateFallidos.estatus === "cerrados") filas = filas.filter(f => f.estatus !== "pendiente");

    filas = [...filas].sort((a, b) => (b.dias ?? -1) - (a.dias ?? -1));
    renderTablaFallidos(filas, "tabla-fallidos", { incluirRepartidor: true, colspanVacio: 15, checkTodosId: "check-todos-fallidos", btnCerrarId: "btn-cerrar-seleccionados-fallidos", countId: "fallidos-seleccionados-count" });
  }

  // Pedido 2026-12-07: los chips "Por repartidor"/"Por Envíos" (que vivían
  // sueltos arriba de las tarjetas de totales) pasan a un combo único, en
  // la misma línea que las tarjetas — mismo singleton que el resto
  // (crearComboGenerico), reemplaza el toggle manual de clase ".activo".
  crearComboGenerico("combo-modo-fallidos", (valor)=>{
    stateFallidos.modo = valor;
    stateFallidos.choferSeleccionado = null;
    aplicarModoFallidos();
    renderFallidos();
    if(valor === "descontar" && !stateFallidos.descontarCargado) cargarFallidosDescontar();
  });
  document.getElementById("buscar-fallidos-repartidor").addEventListener("input", (e)=>{
    stateFallidos.searchRepartidor = e.target.value.trim().toLowerCase();
    renderFallidosPorChofer();
  });
  crearPopoverGenerico("popover-filtros-fallidos-repartidor");
  crearComboGenerico("combo-tipo-fallidos-repartidor", (valor)=>{ stateFallidos.tipoRepartidor = valor; renderFallidosPorChofer(); });
  document.querySelectorAll("#fallidos-chofer-lista-card th.ordenable").forEach(th=>{
    th.addEventListener("click", ()=>{
      const key = th.dataset.sort;
      if(stateFallidos.sortChofer.key === key) stateFallidos.sortChofer.dir = stateFallidos.sortChofer.dir === "asc" ? "desc" : "asc";
      else stateFallidos.sortChofer = { key, dir: "desc" };
      renderFallidosPorChofer();
    });
  });
  document.getElementById("tabla-fallidos-por-chofer").addEventListener("click", (e)=>{
    const fila = e.target.closest("tr[data-chofer]");
    if(!fila) return;
    stateFallidos.choferSeleccionado = fila.dataset.chofer;
    stateFallidos.choferSeleccionadoNombre = fila.dataset.choferNombre;
    aplicarModoFallidos();
    renderFallidos();
  });
  // Pedido 2026-12-12: antes esto solo filtraba en JS las filas YA
  // cargadas (ventana de 21 días, cerrados solo si estaban cargados) --
  // bug reportado: buscar algo que existía (ej. por dirección) devolvía
  // "sin resultados" porque ni siquiera estaba en memoria. Ahora, con 2+
  // caracteres, dispara buscarFallidosGlobal() (RPC fallidos_buscar,
  // todo el historial, ignora Tipo/Destino/Estatus); con menos de 2
  // caracteres vuelve al listado normal con los filtros de siempre.
  let buscarFallidosTimeout = null;
  document.getElementById("buscar-fallidos").addEventListener("input", (e)=>{
    const texto = e.target.value.trim();
    stateFallidos.search = texto.toLowerCase();
    clearTimeout(buscarFallidosTimeout);
    if(texto.length < 2){
      stateFallidos.resultadoBusqueda = null;
      stateFallidos.buscandoGlobal = false;
      stateFallidos.errorBusquedaGlobal = false;
      renderFallidos();
      return;
    }
    buscarFallidosTimeout = setTimeout(() => buscarFallidosGlobal(texto), 300);
  });
  crearPopoverGenerico("popover-filtros-fallidos");
  crearComboGenerico("combo-tipo-fallidos", (valor)=>{ stateFallidos.tipo = valor; renderFallidos(); });
  crearComboGenerico("combo-destino-fallidos", (valor)=>{ stateFallidos.destino = valor; renderFallidos(); });
  crearComboGenerico("combo-estatus-fallidos", (valor)=>{
    stateFallidos.estatus = valor;
    if(valor === "cerrados" && !stateFallidos.cerradosCargados){
      cargarFallidos({ permitirCache: false });
    } else {
      renderFallidos();
    }
  });
  // Pedido 2026-12-07 (2da vuelta): reemplaza el rango Desde/Hasta (traía
  // datos cortados por el límite de "hasta") por un único campo de día
  // específico sobre Fecha Mercadopacks, en la misma línea que los demás
  // botones. Pedido 2026-12-08: sin día elegido ya NO trae todo el
  // historial -- tope fijo de DIAS_MAX_FALLIDOS días (ver cargarFallidos()).
  const inputFallidosDia = document.getElementById("fallidos-dia");
  const btnFallidosDiaLimpiar = document.getElementById("btn-fallidos-dia-limpiar");
  function actualizarVentanaInfoFallidos(){
    const info = document.getElementById("fallidos-ventana-info");
    info.textContent = "";
  }
  inputFallidosDia.value = stateFallidos.diaEspecifico;
  btnFallidosDiaLimpiar.hidden = !stateFallidos.diaEspecifico;
  actualizarVentanaInfoFallidos();
  inputFallidosDia.addEventListener("change", (e)=>{
    stateFallidos.diaEspecifico = e.target.value || "";
    btnFallidosDiaLimpiar.hidden = !stateFallidos.diaEspecifico;
    actualizarVentanaInfoFallidos();
    cargarFallidos();
  });
  btnFallidosDiaLimpiar.addEventListener("click", ()=>{
    stateFallidos.diaEspecifico = "";
    inputFallidosDia.value = "";
    btnFallidosDiaLimpiar.hidden = true;
    actualizarVentanaInfoFallidos();
    cargarFallidos();
  });

  function abrirEdicionFallido(idInterno, idSeg){
    // Bug real 2026-12-14: `idSeg` llega del dataset del botón (siempre
    // string, ej. "42"), pero `f.seguimiento.id` es un número (bigint de
    // la base) -- la comparación estricta `42 === "42"` siempre daba
    // false para CUALQUIER caso que ya tuviera una fila en
    // fallidos_seguimiento (la inmensa mayoría de los "pendientes" ya
    // tiene una, aunque sea con estatus "pendiente"), así que `fila`
    // quedaba undefined y el modal nunca abría -- a cualquier usuario,
    // no por un tema de permisos.
    const fila = stateFallidos.filas.find(f =>
      f.envio.id_interno === idInterno && String(f.seguimiento ? f.seguimiento.id : "") === String(idSeg)
    );
    if(!fila) return;
    abrirModalAbm(`Caso: ${fila.envio.tracking || idInterno}`, [
      { clave: "estatus", label: "Estatus", tipo: "select", opciones: opcionesEstatusManual(true) },
      { clave: "precio_descuento", label: "Precio a descontar", tipo: "number", mostrarSi: (v) => v.estatus === "descontar" },
      { clave: "observaciones", label: "Observaciones", tipo: "texto" },
    ], fila.seguimiento || { estatus: "pendiente" }, async (vals)=>{
      const cierra = vals.estatus && vals.estatus !== "pendiente";
      const payload = {
        estatus: vals.estatus || "pendiente",
        precio_descuento: vals.precio_descuento ? Number(vals.precio_descuento) : null,
        observaciones: vals.observaciones || null,
        fecha_cierre: cierra ? fechaART(0) : null,
        chofer_lightdata_id_cierre: cierra ? fila.envio.chofer_lightdata_id : null,
      };
      let error;
      if(fila.seguimiento){
        ({ error } = await sb.from("fallidos_seguimiento").update(payload).eq("id", fila.seguimiento.id));
      } else {
        ({ error } = await sb.from("fallidos_seguimiento").insert({ id_interno: idInterno, duplicado: false, ...payload }));
      }
      if(error){ console.error(error); await mostrarAviso("No se pudo guardar."); return false; }
      cargarFallidos();
    });
  }
  document.getElementById("tabla-fallidos").addEventListener("click", (e)=>{
    const btn = e.target.closest(".btn-icono-chico.editar");
    if(btn) abrirEdicionFallido(btn.dataset.idInterno, btn.dataset.idSeg);
  });
  document.getElementById("tabla-fallidos-detalle").addEventListener("click", (e)=>{
    const btn = e.target.closest(".btn-icono-chico.editar");
    if(btn) abrirEdicionFallido(btn.dataset.idInterno, btn.dataset.idSeg);
  });

  // ----- Marcar duplicado: buscar el envío real y agregarle una segunda fila de seguimiento -----
  let duplicadoBuscarTimeout = null;
  async function buscarEnviosParaDuplicado(texto){
    const tbody = document.getElementById("tabla-buscar-duplicado");
    if(!texto || texto.length < 2){
      tbody.innerHTML = `<tr><td colspan="9" class="sin-datos">Escribí al menos 2 caracteres.</td></tr>`;
      return;
    }
    const { data, error } = await sb.from("envios")
      .select("id_interno,tracking,cliente,localidad,cadete,estado,origen,fecha_mercadopacks,envios_contacto_destinatario(direccion)")
      .or(`tracking.ilike.%${texto}%,cliente.ilike.%${texto}%,localidad.ilike.%${texto}%`)
      .limit(20);
    if(error){ console.error(error); tbody.innerHTML = `<tr><td colspan="9" class="sin-datos">Error buscando.</td></tr>`; return; }
    if(!data || !data.length){
      tbody.innerHTML = `<tr><td colspan="9" class="sin-datos">Sin resultados.</td></tr>`;
      return;
    }
    tbody.innerHTML = data.map(e => `
      <tr>
        <td>${e.tracking || "—"}</td>
        <td>${e.cliente || "—"}</td>
        <td>${e.localidad || "—"}</td>
        <td>${tituloNombre(e.cadete) || "—"}</td>
        <td>${formatearFechaHora(e.fecha_mercadopacks)}</td>
        <td>${tituloTexto(e.origen) || "—"}</td>
        <td>${direccionDe(e)}</td>
        <td>${e.estado || "—"}</td>
        <td><button type="button" class="btn-secundario-modal btn-marcar-duplicado" data-id-interno="${e.id_interno}">Marcar duplicado</button></td>
      </tr>`).join("");
  }
  document.getElementById("btn-agregar-duplicado").addEventListener("click", ()=>{
    document.getElementById("buscar-duplicado-fallidos").value = "";
    document.getElementById("tabla-buscar-duplicado").innerHTML = `<tr><td colspan="9" class="sin-datos">Buscá un envío arriba.</td></tr>`;
    document.getElementById("modal-duplicado-fallidos").hidden = false;
  });
  document.getElementById("modal-duplicado-cerrar").addEventListener("click", ()=>{
    document.getElementById("modal-duplicado-fallidos").hidden = true;
  });
  document.getElementById("buscar-duplicado-fallidos").addEventListener("input", (e)=>{
    clearTimeout(duplicadoBuscarTimeout);
    const texto = e.target.value.trim();
    duplicadoBuscarTimeout = setTimeout(() => buscarEnviosParaDuplicado(texto), 300);
  });
  document.getElementById("tabla-buscar-duplicado").addEventListener("click", async (e)=>{
    const btn = e.target.closest(".btn-marcar-duplicado");
    if(!btn) return;
    const { error } = await sb.from("fallidos_seguimiento").insert({
      id_interno: btn.dataset.idInterno, duplicado: true, estatus: "pendiente",
      observaciones: "Hay más de un paquete físico en el sector para este envío.",
    });
    if(error){ console.error(error); await mostrarAviso("No se pudo marcar como duplicado."); return; }
    document.getElementById("modal-duplicado-fallidos").hidden = true;
    cargarFallidos();
  });
