// Fallidos y Cambios (operativo): reemplaza la planilla "Seguimiento Fallidos
// y Devoluciones V2".
// Viene de index.html (Etapa 3b de migración a ES Modules, 2026-11-24).
// Usa el global "lucide" cargado por CDN en index.html.
import { sb } from "../core/supabase.js";
import { formatearFechaHora, tituloTexto, tituloNombre } from "../core/formato.js";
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
    seleccionados: new Set(), // claves "id_interno::id_seguimiento" para cerrar masivamente (pedido 2026-11-19)
    cargando: false, // true mientras cargarFallidos() espera datos reales (no cacheados) -- ver renderFallidos()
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

  function determinarTipoDestinoFallido(envio){
    if(esCambioEnvio(envio)) return { tipo: "Cambio", destino: "Devolver a tienda" };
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

    const claveVentana = `${dia || ""}|${desde || ""}|${hasta || ""}`;
    if(permitirCache && stateFallidos.filas.length && claveVentana === ultimaCargaFallidos.clave
       && (Date.now() - ultimaCargaFallidos.ts) < TTL_CACHE_FALLIDOS_MS){
      renderFallidos(); // ya hay datos vigentes en memoria -- sin red
      return;
    }

    stateFallidos.seleccionados.clear(); // datos frescos: las filas viejas ya no son válidas
    stateFallidos.cargando = true;

    // mapeo/umbrales/nombres NO se esperan los 3 juntos antes de recién
    // empezar a armar D/B (como antes) — eso los hacía esperar de más sin
    // necesitarlo: umbrales y nombres no se usan hasta el render final, y
    // D/B no dependen de ninguno de los 3. Se disparan todos ya mismo, en
    // paralelo entre sí, y A se dispara apenas resuelve mapeo (lo único
    // que sí necesita), sin esperar a que D/B/umbrales/nombres terminen
    // (changelog 2026-12-04 — medido: nombresPorLightdataId solo, paginado
    // por el fix de abajo, podía tardar más que D+B juntos, y antes eso
    // retrasaba el arranque de TODO lo demás sin motivo).
    const mapeoPromise = cargarMapeoFallidos();
    const umbralesPromise = cargarUmbralesFallidos();
    const nombresPromise = cargarNombresPorLightdataId();

    // Bug real 2026-12-10: esto era un simple .select("*") sin paginar --
    // PostgREST corta en 1000 filas por default. Mientras la tabla tuvo
    // menos de 1000 filas nunca se notó; al pasar ese umbral (ej. un
    // cierre masivo de casos viejos), el navegador empezó a traer solo
    // una porción PARCIAL y, sin ORDER BY explícito, ARBITRARIA de los
    // casos ya cerrados -- cualquiera que quedara afuera de esa porción
    // volvía a aparecer como "pendiente" aunque estuviera cerrado en la
    // base (y el número cambiaba en cada recarga, porque la porción
    // devuelta no es estable sin orden). Mismo patrón que ya usa Query D.
    const construirQB = () => {
      let q = sb.from("fallidos_seguimiento").select("*");
      if(desdeCreatedAt) q = q.gte("created_at", desdeCreatedAt);
      if(hastaCreatedAt) q = q.lt("created_at", hastaCreatedAt);
      return q;
    };
    const qBPromise = traerTodasLasPaginas(construirQB);

    await mapeoPromise;
    medir.marcar("mapeo resuelto");
    const estados = Object.keys(stateFallidos.mapeo);
    if(!estados.length){
      stateFallidos.filas = [];
      stateFallidos.cargando = false;
      renderFallidos();
      medir.imprimir();
      return;
    }

    // Pedido 2026-12-08 (optimización de carga): antes eran 2 consultas
    // separadas (por Estado, y por señal de Cambio/Logística Inversa), cada
    // una paginada aparte -- hasta 4 idas y vueltas de red. Medido con
    // EXPLAIN ANALYZE contra producción: ambas condiciones ya usan bien los
    // índices existentes (2026-11-18_indices_envios_fallidos.sql), así que
    // se unifican en una sola función (fallidos_envios_candidatos, ver
    // scripts/migraciones/2026-12-09b_...), paginada igual que antes. El
    // array de estados SIEMPRE se manda como parámetro literal, nunca
    // armado como subconsulta dentro del SQL -- confirmado con EXPLAIN que
    // una subconsulta/JOIN ahí rompe el plan (Seq Scan, ~7s en vez de ~5ms).
    const construirQCandidatos = () =>
      sb.rpc("fallidos_envios_candidatos", { p_estados: estados, p_desde: desde, p_hasta: hasta });
    const candidatosPromise = traerTodasLasPaginas(construirQCandidatos);

    const [
      { data: candidatos, error: errCand },
      { data: seguimiento, error: errB },
    ] = await Promise.all([candidatosPromise, qBPromise]);
    medir.marcar(`candidatos+B resueltos (candidatos=${(candidatos||[]).length}, B=${(seguimiento||[]).length})`);

    if(errCand){ console.error("Error cargando envíos candidatos (fallidos/cambios):", errCand); stateFallidos.filas = []; stateFallidos.cargando = false; renderFallidos(); medir.imprimir(); return; }
    if(errB){ console.error("Error cargando fallidos_seguimiento:", errB); }
    const seguimientoRows = seguimiento || [];

    const enviosById = {};
    (candidatos || []).forEach(e => { enviosById[e.id_interno] = e; });

    const seguimientoPorEnvio = {};
    seguimientoRows.forEach(s => {
      (seguimientoPorEnvio[s.id_interno] = seguimientoPorEnvio[s.id_interno] || []).push(s);
    });

    function construirFilas(){
      const filas = [];
      Object.values(enviosById).forEach(envio => {
        const grupo = seguimientoPorEnvio[envio.id_interno] || [];
        // "A retirar" nunca es un fallido/cambio (el paquete está esperando
        // que el cliente lo retire, no hubo intento fallido), y "Devuelto al
        // cliente" significa que el caso ya se gestionó (pedido del usuario
        // 2026-11-20) — ambos se excluyen acá sin importar cómo esté
        // configurado parametros_fallidos_mapeo ni la señal de logística
        // inversa (qD), salvo que ya tengan un caso abierto a mano
        // (grupo.length), que se respeta.
        const ESTADOS_SIEMPRE_EXCLUIDOS = ["A retirar", "Devuelto al cliente"];
        const clasif = (ESTADOS_SIEMPRE_EXCLUIDOS.includes(envio.estado) && !grupo.length) ? null : determinarTipoDestinoFallido(envio);
        if(!clasif && !grupo.length) return; // sin señal de fallido/cambio y nadie lo tocó a mano: no entra
        const tipo = clasif ? clasif.tipo : "—";
        const destino = clasif ? clasif.destino : "—";
        const original = grupo.find(s => !s.duplicado) || null;
        const duplicados = grupo.filter(s => s.duplicado);
        const base = (seg, duplicado) => ({
          envio, tipo, destino, duplicado,
          seguimiento: seg,
          estatus: seg ? seg.estatus : "pendiente",
          dias: diasDesde(envio.fecha_mercadopacks),
        });
        filas.push(base(original, false));
        duplicados.forEach(s => filas.push(base(s, true)));
      });
      return filas;
    }

    // Pedido 2026-12-05: medido con EXPLAIN ANALYZE contra la base real —
    // cada query individual tarda unos pocos ms del lado de Postgres (los
    // índices existentes alcanzan), así que los ~4s percibidos al entrar
    // NO son una consulta lenta sino la CANTIDAD de idas y vueltas de red
    // en serie antes del primer render. Se muestra la pantalla YA con lo
    // que se tiene (A+D+B, siempre los primeros 3 en resolver) y el resto
    // se completa en segundo plano sin que el usuario espere:
    const tAntesCompute = performance.now();
    stateFallidos.filas = construirFilas();
    stateFallidos.cargando = false;
    ultimaCargaFallidos = { ts: Date.now(), clave: claveVentana };
    renderFallidos();
    medir.marcar(`primer render listo (compute+DOM: ${Math.round(performance.now() - tAntesCompute)}ms, ${stateFallidos.filas.length} filas)`);

    // Pedido 2026-12-05 (2da vuelta): umbrales/nombres (este último paginado
    // — ~1021 filas en choferes_roster, siempre 2 idas y vueltas) eran la
    // ÚLTIMA espera antes del primer render aunque no hiciera falta: los
    // defaults de stateFallidos (umbrales fijos, nombresPorLightdataId
    // vacío -> nombreRepartidorFallido() cae al texto crudo de "cadete")
    // alcanzan para un primer render correcto. Se re-renderiza solo una vez
    // que ya están, para que los nombres/alertas terminen de acomodarse.
    const umbralesNombresPromise = Promise.all([umbralesPromise, nombresPromise]).then(()=>{
      renderFallidos();
      medir.marcar("umbrales+nombres resueltos (re-render)");
    });

    // Casos cerrados cuyo envío ya no aparece en A ni en D (ej. "descontar"
    // sobre un paquete que Lightdata después marcó de otra forma) — era la
    // última consulta 100% serial del camino crítico; tampoco bloquea el
    // primer render, se agrega y se vuelve a renderizar si aparece algo.
    const idsFaltantes = [...new Set(seguimientoRows.map(s => s.id_interno))].filter(id => !enviosById[id]);
    if(idsFaltantes.length){
      // En tandas de 500 ids por .in() -- evita tanto una URL gigante como
      // (mismo bug de arriba) tocar el límite de 1000 filas de PostgREST.
      const enviosC = [];
      let errC = null;
      for(let i = 0; i < idsFaltantes.length && !errC; i += 500){
        const { data, error } = await sb.from("envios")
          .select(COLUMNAS_ENVIO_FALLIDOS)
          .in("id_interno", idsFaltantes.slice(i, i + 500));
        if(error) errC = error;
        else enviosC.push(...(data || []));
      }
      if(errC){ console.error("Error cargando envíos de casos cerrados sin match en A/D:", errC); await umbralesNombresPromise; return; }
      enviosC.forEach(e => { enviosById[e.id_interno] = e; });
      stateFallidos.filas = construirFilas();
      renderFallidos();
      medir.marcar(`casos cerrados sin match agregados (+${enviosC.length})`);
    }

    // Se espera también esto antes de imprimir el resumen de tiempos (antes
    // quedaba colgado, sin await) -- no bloquea nada de arriba, que sigue
    // disparado en paralelo desde el principio.
    await umbralesNombresPromise;
    medir.imprimir();
  }

  function renderKpisFallidos(filas){
    const u = stateFallidos.umbrales;
    const pendientes = filas.filter(f => f.estatus === "pendiente");
    const urgentes = pendientes.filter(f => f.dias !== null && f.dias >= u.prioridad);
    const cerrados = filas.filter(f => f.estatus !== "pendiente");
    const tarjetas = [
      { label: "Pendientes", valor: pendientes.length },
      { label: "Urgentes (Prioridad + Revisar)", valor: urgentes.length },
      { label: "Cerrados en este rango", valor: cerrados.length },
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
      const texto = stateFallidos.cargando ? "Cargando…" : "Sin casos pendientes.";
      tbody.innerHTML = `<tr><td colspan="5" class="sin-datos">${texto}</td></tr>`;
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
    const detalle = enRepartidor && !!stateFallidos.choferSeleccionado;
    document.getElementById("fallidos-chofer-lista-card").hidden = !enRepartidor;
    document.getElementById("fallidos-card-principal").hidden = enRepartidor;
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

  function claveSeleccionFallido(f){
    return `${f.envio.id_interno}::${f.seguimiento ? f.seguimiento.id : ""}`;
  }

  // Arma las filas de la tabla de Fallidos — compartida entre "Todos"
  // (#tabla-fallidos) y el modal de detalle por repartidor
  // (#tabla-fallidos-detalle, sin columna Repartidor porque ya está en el
  // título del modal). `colspanVacio` tiene que matchear la cantidad de
  // columnas de cada thead (15 en Todos, 14 en el modal — cuentan el
  // checkbox de selección y Dirección, agregados 2026-11-19).
  function renderTablaFallidos(filas, tbodyId, { incluirRepartidor, colspanVacio, checkTodosId, btnCerrarId, countId }){
    const tbody = document.getElementById(tbodyId);
    if(!filas.length){
      const texto = stateFallidos.cargando ? "Cargando…" : "Sin casos en este filtro.";
      tbody.innerHTML = `<tr><td colspan="${colspanVacio}" class="sin-datos">${texto}</td></tr>`;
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
        if(fila.seguimiento) Object.assign(fila.seguimiento, payload);
      });
      stateFallidos.seleccionados.clear();
      renderFallidos();

      await Promise.all(filas.map(async ({ idInterno, fila })=>{
        if(fila && fila.seguimiento && fila.seguimiento.id){
          const { error } = await sb.from("fallidos_seguimiento").update(payload).eq("id", fila.seguimiento.id);
          if(error) console.error("Error cerrando caso (update):", error);
        } else {
          const { error } = await sb.from("fallidos_seguimiento").insert({ id_interno: idInterno, duplicado: false, ...payload });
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

    // modo "todos"
    let filas = stateFallidos.filas;
    if(stateFallidos.tipo !== "todos") filas = filas.filter(f => f.tipo === stateFallidos.tipo);
    if(stateFallidos.destino) filas = filas.filter(f => f.destino === stateFallidos.destino);
    if(stateFallidos.estatus === "pendiente") filas = filas.filter(f => f.estatus === "pendiente");
    else if(stateFallidos.estatus === "cerrados") filas = filas.filter(f => f.estatus !== "pendiente");

    renderKpisFallidos(stateFallidos.filas);

    const q = stateFallidos.search;
    if(q){
      filas = filas.filter(f =>
        (f.envio.cadete || "").toLowerCase().includes(q) ||
        (f.envio.cliente || "").toLowerCase().includes(q) ||
        (f.envio.localidad || "").toLowerCase().includes(q) ||
        (f.envio.tracking || "").toLowerCase().includes(q)
      );
    }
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
  document.getElementById("buscar-fallidos").addEventListener("input", (e)=>{
    stateFallidos.search = e.target.value.trim().toLowerCase();
    renderFallidos();
  });
  crearPopoverGenerico("popover-filtros-fallidos");
  crearComboGenerico("combo-tipo-fallidos", (valor)=>{ stateFallidos.tipo = valor; renderFallidos(); });
  crearComboGenerico("combo-destino-fallidos", (valor)=>{ stateFallidos.destino = valor; renderFallidos(); });
  crearComboGenerico("combo-estatus-fallidos", (valor)=>{ stateFallidos.estatus = valor; renderFallidos(); });
  // Pedido 2026-12-07 (2da vuelta): reemplaza el rango Desde/Hasta (traía
  // datos cortados por el límite de "hasta") por un único campo de día
  // específico sobre Fecha Mercadopacks, en la misma línea que los demás
  // botones. Pedido 2026-12-08: sin día elegido ya NO trae todo el
  // historial -- tope fijo de DIAS_MAX_FALLIDOS días (ver cargarFallidos()).
  const inputFallidosDia = document.getElementById("fallidos-dia");
  const btnFallidosDiaLimpiar = document.getElementById("btn-fallidos-dia-limpiar");
  function actualizarVentanaInfoFallidos(){
    const info = document.getElementById("fallidos-ventana-info");
    info.textContent = stateFallidos.diaEspecifico ? "" : `Mostrando los últimos ${DIAS_MAX_FALLIDOS} días`;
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
    const fila = stateFallidos.filas.find(f =>
      f.envio.id_interno === idInterno && (f.seguimiento ? f.seguimiento.id : "") === idSeg
    );
    if(!fila) return;
    abrirModalAbm(`Caso: ${fila.envio.tracking || idInterno}`, [
      { clave: "estatus", label: "Estatus", tipo: "select", opciones: opcionesEstatusManual(true) },
      { clave: "precio_descuento", label: "Precio a descontar", tipo: "number", mostrarSi: (v) => v.estatus === "descontar" },
      { clave: "observaciones", label: "Observaciones", tipo: "texto" },
    ], fila.seguimiento || { estatus: "pendiente" }, async (vals)=>{
      const payload = {
        estatus: vals.estatus || "pendiente",
        precio_descuento: vals.precio_descuento ? Number(vals.precio_descuento) : null,
        observaciones: vals.observaciones || null,
        fecha_cierre: vals.estatus && vals.estatus !== "pendiente" ? fechaART(0) : null,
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
