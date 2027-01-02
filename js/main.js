// Etapa 1 migración a ES Modules (2026-11-24): helpers transversales en js/ — ver docs/reglas_de_negocio.md sección 5.
import { sb } from "./core/supabase.js";
import { formatearFecha, formatearFechaHora, tituloTexto, tituloNombre, formatearMoneda, parsearMoneda } from "./core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "./ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico, crearMultiSelectGenerico, agregarOpcionesCombo } from "./ui/combos.js";
// Etapa 2 migración a ES Modules: modal ABM + ABMs chicos de Configuración en js/ — ver docs/reglas_de_negocio.md sección 5.
import { abrirModalAbm } from "./ui/modal-abm.js";
import { abmVehiculos, abmZonas, abmSectores, abmCordones, abmTamanosPaquete } from "./admin/abm-simple.js";
import { abmLocalidades } from "./admin/abm-localidades.js";
import { abmTurnos } from "./admin/abm-turnos.js";
import { pendientesConfigState, actualizarIconoPendientesConfig } from "./admin/pendientes-config.js";
// Etapa 3a: fechas/porcentajes compartidos + Dashboard de Envíos, Picking Tamaños y Seguimiento en ruta en js/.
import { fechaART, limiteDiaART, diaSiguienteStr, fechaArtDeIso, lunesDeSemana } from "./core/fechas.js";
import { registrarNavegador } from "./core/navegacion.js";
import { iniciarChequeoVersion } from "./ui/banner-actualizacion.js";
import { _pct, _fmtPct } from "./core/porcentajes.js";
import { cargarResumenEnvios } from "./pantallas/dashboard-envios.js";
import { statePickingTamanos, cargarPickingTamanosGrid } from "./pantallas/picking-tamanos.js";
import { cargarRuta } from "./pantallas/ruta.js";
// Etapa 3b: Fallidos y Cambios (operativo) en js/.
import { stateFallidos, cargarFallidos, normEspaciosNombre, claveRepartidorEnvio, claveRepartidorAsistencia, tieneLogisticaInversaReal, cargarNombresPorLightdataId, nombreRepartidorFallido, direccionDe, cordonDe } from "./pantallas/fallidos.js";
// Pedido 2026-12-05: Remitos (devolución a tienda), subsección de Fallidos y Cambios.
import { cargarRemitos } from "./pantallas/remitos.js";
// Etapa 3c: Asistencia de Repartidores + Operación en vivo en js/.
import { cargarAsistencia, cargarOperacionVivo, desuscribirRealtimeAsistencia } from "./pantallas/asistencia.js";
// Etapa 4a: Configuración > Repartidores, Umbrales de alerta y Fallidos (mapeo/umbrales) en js/.
import { cargarAdminChoferes } from "./admin/choferes.js";
import { cargarAdminAlertas } from "./admin/alertas.js";
import { cargarAdminFallidosMapeo, cargarAdminFallidosAlertas } from "./admin/fallidos-config.js";
// Etapa 4b: catálogo compartido de clientes (antes un `let` del IIFE reasignado por 3 pantallas) + labelCliente/nombreCliente en js/.
import { catalogos, labelCliente, nombreCliente } from "./core/catalogos.js";
// Etapa 4c: Envíos (listado) en js/.
import { cargarEnviosListado, inicializarFiltrosEnviosListado, reiniciarFiltrosEnviosListado } from "./pantallas/envios-listado.js";
// Etapa 5a: Configuración > Clientes (detalle, colectas y precios) en js/.
import { cargarAdminClientes } from "./admin/clientes.js";
// Etapa 5b: sesión y permisos por vista (constantes/estado que Usuarios comparte con el login) en js/.
import { VISTAS_DISPONIBLES, stateSesion, puedeVerVista, aplicarPermisosVistas, actualizarIndicadorUsuario, actualizarMarcaCliente } from "./core/sesion.js";
// Etapa 5c: Configuración > Usuarios en js/.

// Etapa 6: Extras y Descuentos (Clientes/Repartidores) en js/.
import { moduloExtrasClientes, moduloExtrasRepartidores } from "./pantallas/extras-liquidacion.js";
// Módulo Colectas (pedido 2026-12-09/10): Planificación + Seguimiento.
import { cargarColectasPlanificacion } from "./pantallas/colectas-planificacion.js";
import { cargarColectasSeguimiento } from "./pantallas/colectas-seguimiento.js";
import { cargarColectasPendientes } from "./pantallas/colectas-pendientes.js";
import { cargarColectasHistorial } from "./pantallas/colectas-historial.js";
import { cargarAdminUsuarios } from "./admin/usuarios.js";
// Etapa 7b: Liquidación Clientes en js/.
import { prepararLiquidacionClientes } from "./pantallas/liquidacion-clientes.js";
// Pedido 2026-12-26: Liquidación Repartidores (motor semanal, espejo leve de Liquidación Clientes).
import { prepararLiquidacionRepartidores } from "./pantallas/liquidacion-repartidores.js";
import { prepararConciliacionPagos } from "./pantallas/conciliacion-pagos.js";
import { cargarLiquidacionConsolidada, cargarAdminRelacionesClientes } from "./pantallas/liquidacion-consolidada.js";
import { cargarAdminParametrosVistas } from "./admin/parametros-vistas.js";
// Pedido 2026-11-25: Mis Liquidaciones (solo lectura, acotada al propio cliente) en js/.
import { cargarMisLiquidaciones } from "./pantallas/mis-liquidaciones.js";
(function(){
  "use strict";

  lucide.createIcons();

  // ===================== Sesión: perfil + permisos por vista =====================

  // Trae el perfil del usuario logueado (nombre/apellido/sector/vistas) y
  // aplica el filtro del sidebar. Si todavía no tiene perfil cargado (ej.
  // una cuenta que ya existía antes de este sistema de permisos, ver
  // migración 2026-11-16_usuarios_y_permisos.sql), se deja pasar con
  // acceso completo a propósito — fail-open para no bloquear a nadie el
  // día del deploy; hay que darle de alta su perfil en Administración >
  // Usuarios para que sus permisos queden realmente acotados.
  async function cargarPerfilSesion(session){
    stateSesion.bloqueado = false;
    if(!session || !session.user){ stateSesion.perfil = null; return; }
    const { data, error } = await sb.from("perfiles_usuario")
      .select("*").eq("auth_user_id", session.user.id).maybeSingle();
    if(error){ console.error("Error cargando perfil de sesión:", error); stateSesion.perfil = null; aplicarPermisosVistas(); return; }
    stateSesion.perfil = data || null;
    if(data && data.activo === false){
      stateSesion.bloqueado = true;
      await mostrarAviso("Tu usuario fue desactivado. Contactá a un administrador.");
      await sb.auth.signOut();
      mostrarLogin();
      return;
    }
    aplicarPermisosVistas();
    actualizarMarcaCliente(); // best-effort, no bloquea el login si falla
  }

  function primeraVistaPermitida(){
    if(puedeVerVista("envios")) return "envios";
    const permitida = VISTAS_DISPONIBLES.find(v => puedeVerVista(v.clave));
    return permitida ? permitida.clave : "envios";
  }

  // Pedido 2026-12-13: al recargar la página (F5) siempre volvía al
  // Dashboard de Envíos, sin importar en qué pantalla estuviera trabajando
  // el usuario -- `seleccionarVista()` guarda acá la última vista
  // elegida, y esto decide con qué arrancar la app en vez de
  // primeraVistaPermitida() a secas. "detalle-liquidacion-cliente" queda
  // afuera a propósito: depende de un `periodo` en memoria (la liquidación
  // que se estaba viendo) que se pierde con el reload, así que se vuelve a
  // su pantalla de lista (`volver`) en vez de a un detalle roto.
  const CLAVE_ULTIMA_VISTA = "mp_ultima_vista";
  function vistaInicial(){
    const guardada = localStorage.getItem(CLAVE_ULTIMA_VISTA);
    if(!guardada || !vistas[guardada]) return primeraVistaPermitida();
    const clave = (guardada === "detalle-liquidacion-cliente" || guardada === "detalle-liquidacion-repartidor") ? vistas[guardada].volver : guardada;
    return puedeVerVista(clave) ? clave : primeraVistaPermitida();
  }

  const loginView = document.getElementById("login-view");
  const appView = document.getElementById("app-view");
  const loginForm = document.getElementById("login-form");
  const loginError = document.getElementById("login-error");
  const logoutBtn = document.getElementById("logout-btn");
  const bootLoader = document.getElementById("boot-loader");

  // Supabase devuelve mensajes en inglés y, a propósito, no distingue
  // "no existe el usuario" de "contraseña incorrecta" (evita que alguien
  // use el login para averiguar qué emails están registrados) — acá solo
  // se traduce el mensaje a algo claro, sin inventar una distinción que
  // el propio Supabase tampoco da.
  function mensajeErrorLogin(error){
    const msg = (error && error.message || "").toLowerCase();
    if(msg.includes("invalid login credentials")){
      return "Email o contraseña incorrectos.";
    }
    if(msg.includes("email not confirmed")){
      return "Esta cuenta todavía no fue confirmada.";
    }
    if(msg.includes("too many requests") || msg.includes("rate limit")){
      return "Demasiados intentos — esperá un momento y volvé a probar.";
    }
    return "No se pudo iniciar sesión. Intentá de nuevo.";
  }

  // Supabase dispara onAuthStateChange periódicamente para renovar el
  // token de sesión (no solo al loguearse) — mostrarApp() se llama cada
  // vez que eso pasa, así que NO hay que resetear la vista activa salvo
  // la primera vez que se muestra la app (bug real reportado 2026-11-15:
  // la pantalla "saltaba sola" a Seguimiento de Envíos cada tanto tiempo
  // mientras alguien miraba otra sección).
  let appYaMostrada = false;
  // Pedido 2026-11-27: antes se mostraba el sidebar completo (appView.hidden
  // = false) ANTES de que cargarPerfilSesion() terminara de traer el perfil,
  // así que un usuario no-admin veía por un instante todas las secciones y
  // recién unos segundos después se achicaba a sus accesos reales. El
  // "primer mostrarApp" queda registrado en esta promesa para que CUALQUIER
  // llamada a mostrarApp (hay 2 casi simultáneas al loguearse: la del
  // submit del form y la de sb.auth.onAuthStateChange("SIGNED_IN")) espere
  // a que el perfil y sus permisos ya estén aplicados antes de mostrar
  // appView — si solo se chequeaba `appYaMostrada` (booleano, se pone en
  // true ANTES del primer await), la segunda llamada entraba por la rama
  // de "ya mostrada" mientras la primera todavía estaba esperando el
  // perfil, y mostraba el sidebar completo de una, sin esperar nada.
  let cargaInicialPromise = null;

  // Pedido 2026-11-27: mientras se espera sesión/perfil (getSession() al
  // abrir la página, o cargarPerfilSesion() al loguearse) ya no queda la
  // pantalla sin nada — bootLoader (logo pulsando, mismo fondo de marca)
  // cubre ese hueco. Se oculta recién cuando login o app quedan listos
  // para mostrarse, con un fade en vez de un corte seco.
  function mostrarAppView(){
    appView.hidden = false;
    bootLoader.classList.add("oculto");
    requestAnimationFrame(()=> appView.classList.add("visible"));
  }

  async function mostrarApp(session){
    loginView.hidden = true;
    if(!appYaMostrada){
      appYaMostrada = true;
      cargaInicialPromise = (async () => {
        await cargarPerfilSesion(session);
        if(stateSesion.bloqueado) return; // cargarPerfilSesion ya deslogueó
        mostrarAppView();
        actualizarIndicadorUsuario(session && session.user ? session.user.email : "—");
        seleccionarVista(vistaInicial());
        // Vehículos/Zonas/Turnos/Localidades se usan en los modales de
        // "Agregar/Editar chofer" de Asistencia, aunque el usuario nunca
        // haya entrado a Administración.
        abmVehiculos.cargar();
        abmZonas.cargar();
        abmTurnos.cargar();
        abmCordones.cargar();
        abmLocalidades.cargar();
      })();
      await cargaInicialPromise;
    } else {
      if(cargaInicialPromise) await cargaInicialPromise;
      if(stateSesion.bloqueado) return;
      mostrarAppView();
      actualizarIndicadorUsuario(session && session.user ? session.user.email : "—");
    }
  }

  function mostrarLogin(){
    appView.hidden = true;
    appView.classList.remove("visible");
    loginView.hidden = false;
    bootLoader.classList.add("oculto");
    appYaMostrada = false;
  }

  loginForm.addEventListener("submit", async (e)=>{
    e.preventDefault();
    loginError.textContent = "";
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    // Pedido 2026-11-27: desde que se envía el login hasta que aplicarPermisosVistas()
    // termina (signInWithPassword + cargarPerfilSesion), antes no había
    // ningún indicador — loginView ya se oculta en mostrarApp() pero
    // appView todavía no se muestra, así que quedaba una pantalla sin
    // nada. bootLoader cubre ese tramo también.
    loginView.hidden = true;
    bootLoader.classList.remove("oculto");
    const { data: loginData, error } = await sb.auth.signInWithPassword({ email, password });
    if(error){
      bootLoader.classList.add("oculto");
      loginView.hidden = false;
      loginError.textContent = mensajeErrorLogin(error);
      return;
    }
    // Pedido 2026-12-26: un login explícito (vs. un refresh con sesión ya
    // activa, que sí debe respetar CLAVE_ULTIMA_VISTA) siempre arranca en
    // el dashboard inicial -- si no se borra acá, vistaInicial() manda a
    // la última pantalla que haya dejado abierta OTRA sesión/usuario en
    // este mismo navegador.
    localStorage.removeItem(CLAVE_ULTIMA_VISTA);
    mostrarApp(loginData.session);
  });

  // Recarga completa de la página (no solo mostrarLogin()) — bug real
  // 2026-11-20: al cerrar sesión y entrar con OTRO usuario en la misma
  // pestaña, se veían por un instante los datos del usuario anterior
  // (decenas de variables de estado en memoria — stateFallidos,
  // adminUsuariosData, stateEnviosListado, etc. — nunca se limpiaban al
  // desloguear). Recargar la página es la única forma de garantizar que
  // no quede nada de la sesión anterior en memoria, en vez de tener que
  // acordarse de resetear cada variable de estado del sistema a mano.
  logoutBtn.addEventListener("click", async ()=>{
    await sb.auth.signOut();
    window.location.reload();
  });

  // ===================== Sidebar: navegación + colapsar =====================
  // RWD (ver CLAUDE.md "Responsive"): mismo botón, comportamiento distinto
  // según el ancho -- en desktop (>768px) colapsa a rail de íconos; en
  // mobile (<=768px) el sidebar es un overlay oculto por defecto, y este
  // botón lo abre/cierra con un backdrop detrás (ver CSS de .sidebar y
  // #sidebar-backdrop). Un solo breakpoint literal (768) en vez de leer la
  // variable CSS --sidebar-w: los media queries de CSS no pueden usar
  // variables en la condición, así que este número se repite ahí también
  // a propósito -- si se cambia uno, cambiar el otro.
  const BP_MOBILE = 768;
  const sidebar = document.getElementById("sidebar");
  const sidebarBackdrop = document.getElementById("sidebar-backdrop");
  function esMobile(){ return window.innerWidth <= BP_MOBILE; }
  function cerrarSidebarMobile(){
    sidebar.classList.remove("abierto-mobile");
    sidebarBackdrop.classList.remove("visible");
  }
  document.getElementById("sidebar-toggle").addEventListener("click", ()=>{
    if(esMobile()){
      sidebar.classList.toggle("abierto-mobile");
      sidebarBackdrop.classList.toggle("visible", sidebar.classList.contains("abierto-mobile"));
    } else {
      sidebar.classList.toggle("colapsado");
    }
  });
  sidebarBackdrop.addEventListener("click", cerrarSidebarMobile);
  // El botón de afuera (header, siempre visible en mobile) solo necesita
  // abrir -- cerrar ya lo cubren el backdrop y el cambio de vista.
  document.getElementById("sidebar-toggle-mobile").addEventListener("click", ()=>{
    sidebar.classList.add("abierto-mobile");
    sidebarBackdrop.classList.add("visible");
  });

  const vistas = {
    "mis-liquidaciones": { titulo: "Mis Liquidaciones", icono: "receipt", el: document.getElementById("vista-mis-liquidaciones") },
    "envios": { titulo: "Dashboard de Envíos", icono: "package", el: document.getElementById("vista-envios") },
    "envios-listado": { titulo: "Envíos", icono: "list", el: document.getElementById("vista-envios-listado") },
    "fallidos": { titulo: "Fallidos y Cambios", icono: "rotate-ccw", el: document.getElementById("vista-fallidos") },
    "remitos": { titulo: "Remitos", icono: "file-text", el: document.getElementById("vista-remitos") },
    "picking-tamanos": { titulo: "Picking Tamaños", icono: "scan-line", el: document.getElementById("vista-picking-tamanos") },
    "repa-ruta": { titulo: "Seguimiento en Ruta", icono: "map-pin", el: document.getElementById("vista-repa-ruta") },
    "repa-asistencia": { titulo: "Asistencia de Repartidores", icono: "clipboard-check", el: document.getElementById("vista-repa-asistencia") },
    "repa-vivo": { titulo: "Operación en vivo", icono: "radio", el: document.getElementById("vista-repa-vivo") },
    "colectas-planificacion": { titulo: "Colectas · Planificación", icono: "calendar-clock", el: document.getElementById("vista-colectas-planificacion") },
    "colectas-seguimiento": { titulo: "Colectas · Seguimiento", icono: "map-pin", el: document.getElementById("vista-colectas-seguimiento") },
    "colectas-pendientes": { titulo: "Colectas · Pendientes de ingreso", icono: "package-open", el: document.getElementById("vista-colectas-pendientes") },
    "colectas-historial": { titulo: "Colectas · Historial", icono: "history", el: document.getElementById("vista-colectas-historial") },
    "liquidacion-clientes": { titulo: "Liquidación Clientes", icono: "building-2", el: document.getElementById("vista-liquidacion-clientes") },
    "liquidacion-consolidada": { titulo: "Liquidación Consolidada", icono: "layers", el: document.getElementById("vista-liquidacion-consolidada") },
    "detalle-liquidacion-cliente": { titulo: "Liquidación Clientes", icono: "building-2", el: document.getElementById("vista-detalle-liquidacion-cliente"), volver: "liquidacion-clientes" },
    "liquidacion-repartidores": { titulo: "Liquidación Repartidores", icono: "truck", el: document.getElementById("vista-liquidacion-repartidores") },
    "detalle-liquidacion-repartidor": { titulo: "Liquidación Repartidores", icono: "truck", el: document.getElementById("vista-detalle-liquidacion-repartidor"), volver: "liquidacion-repartidores" },
    "extras-liquidacion-clientes": { titulo: "Adicionales (Clientes)", icono: "list-plus", el: document.getElementById("vista-extras-liquidacion-clientes"), volver: "liquidacion-clientes" },
    "extras-liquidacion-repartidores": { titulo: "Adicionales (Repartidores)", icono: "list-plus", el: document.getElementById("vista-extras-liquidacion-repartidores"), volver: "liquidacion-repartidores" },
    "conciliacion-pagos-repartidores": { titulo: "Conciliación de Pagos", icono: "hand-coins", el: document.getElementById("vista-conciliacion-pagos-repartidores") },
    "admin": { titulo: "Configuración", icono: "settings", el: document.getElementById("vista-admin") },
  };

  // Qué sub-sección de Configuración está activa — "bienvenida" (default,
  // pantalla explicativa) o una de los ABM/parámetros. Es el submenú
  // DENTRO de la pantalla (.config-sidebar) el que decide esto, no el
  // sidebar principal — ver seleccionarModoAdmin().
  let modoAdminActual = "bienvenida";
  const MODOS_ADMIN = ["bienvenida","choferes","vehiculos","zonas","turnos","localidades","tamanos-paquete","cordones","alertas","fallidos","sectores","clientes","relaciones-clientes","vistas","usuarios"];

  function seleccionarModoAdmin(modo){
    // Pedido 2026-12-01 (accesos granulares): si el botón de ese modo
    // está oculto por permisos (`data-vista`, ver aplicarPermisosVistas()
    // en js/core/sesion.js), no entrar igual solo porque algo lo haya
    // pedido (ej. quedó como "último modo" de una sesión anterior con
    // más permisos) — cae a la bienvenida en vez de mostrar una sección
    // a la que no debería tener acceso.
    if(modo !== "bienvenida"){
      const boton = document.querySelector(`.config-nav-item[data-modo-admin-link="${modo}"]`);
      if(boton && boton.hidden) modo = "bienvenida";
    }
    modoAdminActual = modo;
    document.querySelectorAll(".config-nav-item").forEach(b=>b.classList.toggle("activo", b.dataset.modoAdminLink === modo));
    MODOS_ADMIN.forEach(m=>{
      document.getElementById("admin-" + m).hidden = m !== modo;
    });
    if(modo === "choferes") cargarAdminChoferes();
    if(modo === "vehiculos") abmVehiculos.cargar();
    if(modo === "zonas") abmZonas.cargar();
    if(modo === "turnos") abmTurnos.cargar();
    if(modo === "localidades") abmLocalidades.cargar();
    if(modo === "tamanos-paquete") abmTamanosPaquete.cargar();
    if(modo === "cordones") abmCordones.cargar();
    if(modo === "alertas") cargarAdminAlertas();
    if(modo === "fallidos"){ cargarAdminFallidosMapeo(); cargarAdminFallidosAlertas(); }
    if(modo === "sectores") abmSectores.cargar();
    if(modo === "clientes") cargarAdminClientes();
    if(modo === "relaciones-clientes") cargarAdminRelacionesClientes();
    if(modo === "vistas") cargarAdminParametrosVistas();
    if(modo === "usuarios") cargarAdminUsuarios();
  }

  function seleccionarVista(v){
    // RWD: al navegar en mobile, el overlay del sidebar se cierra solo --
    // si no, taparía toda la pantalla nueva hasta que el usuario lo
    // cierre a mano.
    cerrarSidebarMobile();
    localStorage.setItem(CLAVE_ULTIMA_VISTA, v);
    document.querySelectorAll(".nav-item, .nav-subitem").forEach(b=>b.classList.toggle("activo", b.dataset.vista === v));
    document.querySelector('.nav-group-label[data-grupo="fallidos-cambios"]').classList.toggle("activo", v === "fallidos" || v === "remitos");
    document.querySelector('.nav-group-label[data-grupo="repartidores"]').classList.toggle("activo", v === "repa-ruta" || v === "repa-asistencia" || v === "repa-vivo");
    document.querySelector('.nav-group-label[data-grupo="colectas"]').classList.toggle("activo", v === "colectas-planificacion" || v === "colectas-seguimiento" || v === "colectas-pendientes" || v === "colectas-historial");
    document.querySelector('.nav-group-label[data-grupo="liquidacion-clientes"]').classList.toggle("activo", v === "mis-liquidaciones" || v === "liquidacion-clientes" || v === "detalle-liquidacion-cliente" || v === "liquidacion-consolidada" || v === "extras-liquidacion-clientes");
    document.querySelector('.nav-group-label[data-grupo="liquidacion-repartidores"]').classList.toggle("activo", v === "liquidacion-repartidores" || v === "detalle-liquidacion-repartidor" || v === "extras-liquidacion-repartidores" || v === "conciliacion-pagos-repartidores");
    document.querySelector('.nav-subitem[data-vista="liquidacion-clientes"]').classList.toggle("activo", v === "liquidacion-clientes" || v === "detalle-liquidacion-cliente");
    document.querySelector('.nav-subitem[data-vista="liquidacion-repartidores"]').classList.toggle("activo", v === "liquidacion-repartidores" || v === "detalle-liquidacion-repartidor");
    document.querySelector('.nav-subitem[data-vista="conciliacion-pagos-repartidores"]').classList.toggle("activo", v === "conciliacion-pagos-repartidores");
    Object.entries(vistas).forEach(([key, cfg])=>{ cfg.el.hidden = key !== v; });
    document.getElementById("titulo-vista").textContent = vistas[v].titulo;
    // Pedido 2026-11-24: ">" (hijo directo) a propósito — el ícono del
    // nuevo botón "Volver" (chevron-left) vive ADENTRO de ese botón, un
    // nieto de .header-titulo, no un hijo directo como el ícono del
    // título; sin el ">" el selector lo encontraba a él primero.
    const iconoTitulo = document.querySelector(".header-titulo > i, .header-titulo > svg");
    if(iconoTitulo){
      const nuevo = document.createElement("i");
      nuevo.id = "icono-titulo-vista";
      nuevo.setAttribute("data-lucide", vistas[v].icono);
      iconoTitulo.replaceWith(nuevo);
      lucide.createIcons();
    }
    // Pedido 2026-11-24: "Volver" es un único botón (ícono "<" nada más)
    // en el header, al lado del título — ya no un botón de texto suelto
    // abajo de cada pantalla. Las pantallas que lo necesitan lo declaran
    // en `vistas[v].volver` (la vista de destino).
    const btnVolver = document.getElementById("btn-volver-header");
    btnVolver.hidden = !vistas[v].volver;
    btnVolver.onclick = vistas[v].volver ? () => seleccionarVista(vistas[v].volver) : null;
    lucide.createIcons();
    if(v === "mis-liquidaciones") cargarMisLiquidaciones();
    if(v === "envios") cargarResumenEnvios();
    if(v === "envios-listado") inicializarFiltrosEnviosListado().then(()=> reiniciarFiltrosEnviosListado()).then(()=> cargarEnviosListado(true));
    if(v === "fallidos") cargarFallidos({ permitirCache: true });
    if(v === "remitos") cargarRemitos();
    if(v === "picking-tamanos"){
      // Pedido 2026-11-23: siempre debe estar posicionado en "hoy" al
      // entrar a la pantalla, aunque la vez anterior se haya quedado
      // filtrando otro día.
      statePickingTamanos.fecha = fechaART(0);
      document.getElementById("picking-tamanos-fecha").value = statePickingTamanos.fecha;
      cargarPickingTamanosGrid();
    }
    if(v === "repa-ruta") cargarRuta();
    if(v === "repa-asistencia") cargarAsistencia();
    else desuscribirRealtimeAsistencia();
    if(v === "repa-vivo") cargarOperacionVivo();
    if(v === "colectas-planificacion") cargarColectasPlanificacion();
    if(v === "colectas-seguimiento") cargarColectasSeguimiento();
    if(v === "colectas-pendientes") cargarColectasPendientes();
    if(v === "colectas-historial") cargarColectasHistorial();
    if(v === "liquidacion-clientes") prepararLiquidacionClientes();
    if(v === "liquidacion-repartidores") prepararLiquidacionRepartidores();
    if(v === "liquidacion-consolidada") cargarLiquidacionConsolidada();
    if(v === "extras-liquidacion-clientes") moduloExtrasClientes.inicializar().then(()=> moduloExtrasClientes.cargar());
    if(v === "extras-liquidacion-repartidores") moduloExtrasRepartidores.inicializar().then(()=> moduloExtrasRepartidores.cargar());
    if(v === "conciliacion-pagos-repartidores") prepararConciliacionPagos();
    if(v === "admin") seleccionarModoAdmin(modoAdminActual);
  }
  registrarNavegador(seleccionarVista);
  iniciarChequeoVersion();

  document.querySelectorAll(".nav-item, .nav-subitem").forEach(btn=>{
    btn.addEventListener("click", ()=> seleccionarVista(btn.dataset.vista));
  });

  // Clic en el grupo "Seguimiento de Repartidores"/"Liquidaciones" (el
  // título, no un sub-ítem puntual) solo despliega/colapsa sus sub-ítems —
  // para entrar a una sección hay que clickear el sub-ítem en sí (pedido
  // 2026-11-16). Bug real 2026-11-25: con el sidebar colapsado (68px) los
  // sub-ítems están siempre en display:none sin importar la clase
  // "abierto" — tocar el grupo ahí no hacía nada visible. Si el sidebar
  // está colapsado, el clic lo expande primero (mismo toggle que el botón
  // de abrir/cerrar) y recién después abre el grupo, para que los
  // sub-ítems ya se vean desplegados apenas se expande.
  // Pedido 2026-12-08: acordeón -- al abrir un grupo, cualquier otro grupo
  // que haya quedado abierto se cierra solo (antes se podían acumular
  // varios abiertos a la vez, alargando el sidebar sin necesidad).
  function alternarGrupoNav(grupo){
    const esteGrupo = grupo.closest(".nav-group");
    const yaAbierto = esteGrupo.classList.contains("abierto");
    document.querySelectorAll(".nav-group.abierto").forEach(g => { if(g !== esteGrupo) g.classList.remove("abierto"); });
    if(sidebar.classList.contains("colapsado")){
      sidebar.classList.remove("colapsado");
      esteGrupo.classList.add("abierto");
      return;
    }
    esteGrupo.classList.toggle("abierto", !yaAbierto);
  }
  document.querySelector('.nav-group-label[data-grupo="fallidos-cambios"]').addEventListener("click", (e)=> alternarGrupoNav(e.currentTarget));
  document.querySelector('.nav-group-label[data-grupo="repartidores"]').addEventListener("click", (e)=> alternarGrupoNav(e.currentTarget));
  document.querySelector('.nav-group-label[data-grupo="colectas"]').addEventListener("click", (e)=> alternarGrupoNav(e.currentTarget));
  document.querySelector('.nav-group-label[data-grupo="liquidacion-clientes"]').addEventListener("click", (e)=> alternarGrupoNav(e.currentTarget));
  document.querySelector('.nav-group-label[data-grupo="liquidacion-repartidores"]').addEventListener("click", (e)=> alternarGrupoNav(e.currentTarget));

  // Submenú de Configuración, DENTRO de la pantalla (ver .config-sidebar).
  document.querySelectorAll(".config-nav-item").forEach(btn=>{
    btn.addEventListener("click", ()=> seleccionarModoAdmin(btn.dataset.modoAdminLink));
  });

  // ======================================================================
  // Administración — Choferes, Vehículos, Zonas, Turnos, Localidades,
  // Alertas. Reemplaza "Listado de Choferes" / "Localidades" / "Parámetros"
  // del Sheet. Patrón fijo (ver reglas_de_negocio.md sección 0): filas en
  // modo lectura, columna "Opciones" a la derecha con editar/borrar, alta
  // y edición abren el mismo modal.
  // ======================================================================

  // (La navegación entre sub-secciones de Configuración ahora la maneja
  // seleccionarModoAdmin(), llamada desde el sidebar — ver seleccionarVista().)


  // Al cargar la página, y ante cualquier cambio de sesión (login/logout
  // en otra pestaña, token vencido, etc.), decide qué vista mostrar.
  sb.auth.onAuthStateChange((_event, session)=>{
    if(session) mostrarApp(session); else mostrarLogin();
  });

  sb.auth.getSession().then(({ data: { session } })=>{
    if(session) mostrarApp(session); else mostrarLogin();
  });

  // ===================== Tooltip flotante (mismo formato que el resto de la página) =====================
  function mostrarTooltipFlotante(elx){
    const texto = elx.dataset.tip;
    if(!texto) return;
    const tip = document.getElementById("tooltipFlotante");
    tip.textContent = texto;
    tip.hidden = false;
    const r = elx.getBoundingClientRect();
    const margen = 8;
    let top = r.bottom + margen;
    let left = r.left;
    tip.style.left = left + "px";
    tip.style.top = top + "px";
    const tr = tip.getBoundingClientRect();
    if(tr.right > window.innerWidth - margen) left -= (tr.right - (window.innerWidth - margen));
    if(left < margen) left = margen;
    if(tr.bottom > window.innerHeight - margen) top = r.top - tr.height - margen;
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  }
  function ocultarTooltipFlotante(){
    document.getElementById("tooltipFlotante").hidden = true;
  }
  document.addEventListener("mouseover", (e)=>{
    const elx = e.target.closest("[data-tip]"); if(elx) mostrarTooltipFlotante(elx);
  });
  document.addEventListener("mouseout", (e)=>{
    if(e.target.closest("[data-tip]")) ocultarTooltipFlotante();
  });
  document.addEventListener("focusin", (e)=>{
    const elx = e.target.closest("[data-tip]"); if(elx) mostrarTooltipFlotante(elx);
  });
  document.addEventListener("focusout", (e)=>{
    if(e.target.closest("[data-tip]")) ocultarTooltipFlotante();
  });
})();
