// Configuración > Repartidores (roster choferes_roster): grilla con filtros,
// detalle, alta/edición/borrado y aviso de pendientes de completar.
// Viene de index.html (Etapa 4a de migración a ES Modules, 2026-11-25).
// Usa el global "lucide" cargado por CDN en index.html.
import { sb } from "../core/supabase.js";
import { tituloNombre, tituloTexto } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico, crearMultiSelectGenerico } from "../ui/combos.js";
import { abmVehiculos, abmZonas } from "./abm-simple.js";
import { abmTurnos } from "./abm-turnos.js";
import { abmLocalidades } from "./abm-localidades.js";
import { pendientesConfigState, actualizarIconoPendientesConfig } from "./pendientes-config.js";

  // ----- Choferes (roster): más campos, con combos de Vehículo/Zona referenciando sus propios ABM -----
  let adminChoferesData = [];
  let adminChoferesLightdataUsuarios = {}; // id -> usuario (de lightdata_usuarios), para la columna "Usuario"
  // Pedido 2026-12-09: zona/localidades dejaron de ser un valor único por
  // repartidor (un repartidor puede hacer zonas distintas según el turno,
  // ej. Andrés CABA a las 12:00 y Zona Norte a las 15:00) — ahora viven en
  // choferes_roster_turno (chofer_id -> [{id, turno, zona, localidades}]).
  let adminChoferesTurnos = {}; // chofer_id -> array de filas de choferes_roster_turno
  let adminChoferesSearch = "";
  let adminChoferesSoloPendientes = false;
  let adminChoferesFiltros = { vehiculo: "", turno: "", zona: "", activo: "", sabado: "" };
  // 858 filas (toda la plantilla histórica, no solo los activos) — se
  // piden UNA vez por sesión, no cada vez que se entra a la pantalla
  // (ver Regla de consultas, reglas_de_negocio.md sección 1, 2026-11-21).
  // Alta/edición/borrado actualizan `adminChoferesData` a mano, así que
  // no hace falta volver a pedir nada después de esas acciones.
  let adminChoferesCargado = false;

  function turnosDe(choferId){
    return adminChoferesTurnos[choferId] || [];
  }

  // El servidor tiene un tope duro (`db-max-rows=1000`, PostgREST) que
  // trunca la respuesta aunque se pida `.range()` más allá -- bug real
  // 2026-12-11: "Walter Torres" (fila 1031 de 1058 en orden alfabético)
  // nunca se cargaba y faltaba en el listado de Repartidores (701
  // repartidores pendientes, pero la query solo traía las primeras 1000).
  // Hay que pedir página por página hasta que una venga con menos filas
  // que el tamaño de página.
  async function traerTodasLasPaginas(construirQuery){
    const TAMANO_PAGINA = 1000;
    let desde = 0, todas = [], errorFinal = null;
    while(true){
      const { data, error } = await construirQuery().range(desde, desde + TAMANO_PAGINA - 1);
      if(error){ errorFinal = error; break; }
      todas = todas.concat(data || []);
      if(!data || data.length < TAMANO_PAGINA) break;
      desde += TAMANO_PAGINA;
    }
    return { data: todas, error: errorFinal };
  }

  export async function cargarAdminChoferes(){
    if(adminChoferesCargado){
      await Promise.all([abmVehiculos.cargar(), abmZonas.cargar(), abmLocalidades.cargar()]);
      return;
    }
    const [{ data, error }, { data: turnosData, error: errorTurnos }] = await Promise.all([
      traerTodasLasPaginas(() => sb.from("choferes_roster").select("*").order("nombre")),
      traerTodasLasPaginas(() => sb.from("choferes_roster_turno").select("*").order("orden")),
      abmVehiculos.cargar(), abmZonas.cargar(), abmLocalidades.cargar(),
    ]);
    if(error){ console.error("Error cargando choferes_roster:", error); return; }
    if(errorTurnos){ console.error("Error cargando choferes_roster_turno:", errorTurnos); }
    adminChoferesData = data || [];
    adminChoferesTurnos = {};
    for(const t of (turnosData || [])){
      (adminChoferesTurnos[t.chofer_id] ||= []).push(t);
    }
    adminChoferesCargado = true;

    const idsLightdata = adminChoferesData.map(f => f.lightdata_id).filter(id => id != null);
    adminChoferesLightdataUsuarios = {};
    if(idsLightdata.length){
      const { data: usuariosLd, error: errorLd } = await sb.from("lightdata_usuarios").select("lightdata_id,usuario").in("lightdata_id", idsLightdata);
      if(errorLd){ console.error("Error cargando lightdata_usuarios:", errorLd); }
      else for(const u of usuariosLd) adminChoferesLightdataUsuarios[u.lightdata_id] = u.usuario;
    }

    llenarFiltrosAdminChoferes();
    inicializarCombosModalChofer();
    renderAdminChoferes();
    actualizarAvisoChoferesPendientes();
  }

  // Las opciones de los combos-filtro de Vehículo/Turno/Zona salen de los
  // valores que realmente tienen los repartidores cargados (si no habría
  // opciones sin ningún resultado). Los <li> se arman solo la primera vez
  // (crearComboGenerico engancha los listeners sobre esos <li> puntuales —
  // regla 7 del dashboard: lo que el <script> engancha tiene que existir
  // antes, y acá además no hay que re-enganchar en cada recarga).
  let adminChoferesFiltrosInicializados = false;

  function llenarFiltrosAdminChoferes(){
    const opciones = (campo, formatear) => [...new Set(adminChoferesData.map(f => f[campo]).filter(v => v != null && v !== ""))]
      .sort()
      .map(v => `<li data-valor="${v}">${formatear ? formatear(v) : v}</li>`)
      .join("");

    // Pedido 2026-12-09: turno/zona ahora viven en choferes_roster_turno
    // (un repartidor puede tener zonas distintas según el turno) — el
    // combo-filtro ofrece cada turno/zona INDIVIDUAL que aparezca en
    // algún turno de algún repartidor, no un campo único del repartidor.
    const todosLosTurnos = Object.values(adminChoferesTurnos).flat();
    const turnosUnicos = [...new Set(todosLosTurnos.map(t => t.turno).filter(Boolean))].sort();
    const zonasUnicas = [...new Set(todosLosTurnos.map(t => t.zona).filter(Boolean))].sort();

    document.querySelector("#combo-vehiculo-choferes .combo-filtro-lista").innerHTML = `<li data-valor="" aria-selected="true">Todos</li>` + opciones("tipo_vehiculo");
    document.querySelector("#combo-turno-choferes .combo-filtro-lista").innerHTML = `<li data-valor="" aria-selected="true">Todos</li>` + turnosUnicos.map(t => `<li data-valor="${t}">${t}</li>`).join("");
    document.querySelector("#combo-zona-choferes .combo-filtro-lista").innerHTML = `<li data-valor="" aria-selected="true">Todas</li>` + zonasUnicas.map(z => `<li data-valor="${z}">${z}</li>`).join("");

    if(!adminChoferesFiltrosInicializados){
      crearPopoverGenerico("popover-filtros-choferes");
      crearComboGenerico("combo-vehiculo-choferes", (valor)=>{ adminChoferesFiltros.vehiculo = valor; renderAdminChoferes(); });
      crearComboGenerico("combo-turno-choferes", (valor)=>{ adminChoferesFiltros.turno = valor; renderAdminChoferes(); });
      crearComboGenerico("combo-zona-choferes", (valor)=>{ adminChoferesFiltros.zona = valor; renderAdminChoferes(); });
      crearComboGenerico("combo-activo-choferes", (valor)=>{ adminChoferesFiltros.activo = valor; renderAdminChoferes(); });
      crearComboGenerico("combo-sabado-choferes", (valor)=>{ adminChoferesFiltros.sabado = valor; renderAdminChoferes(); });
      adminChoferesFiltrosInicializados = true;
    }
  }

  // Choferes que se dieron de alta automáticamente desde Lightdata
  // (sincronizar_lightdata.py, ver integracion_usuarios_lightdata.md) y
  // todavía no tienen vehículo/zona/turno/localidad propios.
  function actualizarAvisoChoferesPendientes(){
    const pendientes = adminChoferesData.filter(f => f.pendiente_completar).length;
    const aviso = document.getElementById("aviso-choferes-pendientes");
    aviso.hidden = pendientes === 0;
    document.getElementById("aviso-choferes-pendientes-texto").textContent =
      `${pendientes} repartidor${pendientes === 1 ? "" : "es"} pendiente${pendientes === 1 ? "" : "s"} de completar`;
    const elSubmenu = document.getElementById("contador-choferes-pendientes-submenu");
    elSubmenu.hidden = pendientes === 0;
    elSubmenu.textContent = pendientes;
    pendientesConfigState.choferes = pendientes;
    actualizarIconoPendientesConfig();
  }

  // Pedido 2026-12-03 (2da vuelta): mostrar la lista completa de turnos en
  // la columna de la grilla hacía crecer esa columna con cada turno
  // agregado, desacomodando el ancho de toda la tabla — acá solo se avisa
  // "Múltiple" (con el detalle completo en el tooltip) cuando hay más de
  // uno; el listado completo sigue disponible siempre en "Ver detalle".
  function turnosEnGrilla(f){
    const lista = turnosDe(f.id);
    if(!lista.length) return "—";
    if(lista.length === 1) return lista[0].turno;
    const tip = lista.map(t => `${t.turno} (${t.zona ? tituloTexto(t.zona) : "sin zona"})`).join(", ");
    return `<span data-tip="${tip}">Múltiple</span>`;
  }

  function renderAdminChoferes(){
    let filas = adminChoferesData;
    if(adminChoferesSearch) filas = filas.filter(f =>
      (f.nombre || "").toLowerCase().includes(adminChoferesSearch) ||
      (adminChoferesLightdataUsuarios[f.lightdata_id] || "").toLowerCase().includes(adminChoferesSearch)
    );
    if(adminChoferesSoloPendientes) filas = filas.filter(f => f.pendiente_completar);
    if(adminChoferesFiltros.vehiculo) filas = filas.filter(f => f.tipo_vehiculo === adminChoferesFiltros.vehiculo);
    if(adminChoferesFiltros.turno) filas = filas.filter(f => turnosDe(f.id).some(t => t.turno === adminChoferesFiltros.turno));
    if(adminChoferesFiltros.zona) filas = filas.filter(f => turnosDe(f.id).some(t => t.zona === adminChoferesFiltros.zona));
    if(adminChoferesFiltros.activo) filas = filas.filter(f => !!f.activo === (adminChoferesFiltros.activo === "si"));
    if(adminChoferesFiltros.sabado) filas = filas.filter(f => !!f.asiste_sabado === (adminChoferesFiltros.sabado === "si"));

    const tbody = document.getElementById("tabla-admin-choferes");
    if(!filas.length){
      tbody.innerHTML = `<tr><td colspan="7" class="sin-datos">Sin repartidores. Usá "Agregar repartidor" para empezar.</td></tr>`;
      return;
    }
    tbody.innerHTML = filas.map(f => `
      <tr class="${f.activo ? "" : "fila-inactiva"} ${f.pendiente_completar ? "fila-pendiente-completar" : ""}" data-id="${f.id}">
        <td>${f.pendiente_completar ? `<span class="punto-pendiente" tabindex="0" role="img" data-tip="Pendiente de completar: se dio de alta automáticamente desde Lightdata, todavía le falta vehículo/zona/turno/localidad."></span>` : ""}${tituloNombre(f.nombre)}${f.es_backup ? ' <span class="texto-muted">(backup)</span>' : ""}</td>
        <td>${adminChoferesLightdataUsuarios[f.lightdata_id] || "—"}</td>
        <td>${f.tipo_vehiculo ? tituloTexto(f.tipo_vehiculo) : "—"}</td>
        <td>${turnosEnGrilla(f)}</td>
        <td>${f.activo ? "Sí" : "No"}</td>
        <td>${f.asiste_sabado ? "Sí" : "No"}</td>
        <td class="col-opciones">
          <span class="opciones-fila">
            <button type="button" class="btn-icono-chico ver" data-id="${f.id}" title="Ver detalle"><i data-lucide="eye"></i></button>
            <button type="button" class="btn-icono-chico editar" data-id="${f.id}" title="Editar"><i data-lucide="pencil"></i></button>
            <button type="button" class="btn-icono-chico borrar" data-id="${f.id}" title="Borrar"><i data-lucide="trash-2"></i></button>
          </span>
        </td>
      </tr>
    `).join("");
    lucide.createIcons();
  }

  function abrirDetalleChofer(id){
    const f = adminChoferesData.find(x => x.id === id);
    if(!f) return;
    document.getElementById("modal-detalle-repartidor-titulo").textContent = `Detalle — ${tituloNombre(f.nombre)}`;
    // { icono, label, valor, span } — span para los campos de texto largo
    // (Localidades/Observaciones), que no entran bien en una columna de 3.
    const campos = [
      { icono: "hash", label: "ID Lightdata", valor: f.lightdata_id ?? "—" },
      { icono: "at-sign", label: "Usuario (Lightdata)", valor: adminChoferesLightdataUsuarios[f.lightdata_id] || "—" },
      { icono: "car", label: "Vehículo", valor: f.tipo_vehiculo ? tituloTexto(f.tipo_vehiculo) : "—" },
      { icono: "repeat", label: "Es backup", valor: f.es_backup ? "Sí" : "No" },
      { icono: "check-circle-2", label: "Activo", valor: f.activo ? "Sí" : "No" },
      { icono: "calendar", label: "Asiste sábado", valor: f.asiste_sabado ? "Sí" : "No" },
      { icono: "alert-triangle", label: "Pendiente de completar", valor: f.pendiente_completar ? "Sí" : "No" },
      {
        icono: "clock", label: "Turnos (turno — zona — localidades)",
        valor: turnosDe(f.id).length
          ? turnosDe(f.id).map(t => `${t.turno} — ${t.zona ? tituloTexto(t.zona) : "sin zona"} — ${t.localidades ? tituloTexto(t.localidades) : "sin localidades"}`).join("<br>")
          : "Sin turnos cargados",
        span: true,
      },
      { icono: "sticky-note", label: "Observaciones", valor: f.observaciones || "—", span: true },
    ];
    document.getElementById("modal-detalle-repartidor-cuerpo").innerHTML = `
      <div class="grid-detalle-compacto">
        ${campos.map(c => `
          <div class="campo-detalle${c.span ? " campo-span-completo" : ""}">
            <span class="campo-detalle-label"><i data-lucide="${c.icono}"></i>${c.label}</span>
            <span class="campo-detalle-valor">${c.valor}</span>
          </div>
        `).join("")}
      </div>
    `;
    lucide.createIcons();
    document.getElementById("modal-detalle-repartidor").hidden = false;
  }
  document.getElementById("modal-detalle-repartidor-cerrar").addEventListener("click", ()=>{
    document.getElementById("modal-detalle-repartidor").hidden = true;
  });
  document.getElementById("modal-detalle-repartidor").addEventListener("click", (e)=>{
    if(e.target.id === "modal-detalle-repartidor") document.getElementById("modal-detalle-repartidor").hidden = true;
  });

  document.getElementById("btn-ver-solo-pendientes").addEventListener("click", (e)=>{
    adminChoferesSoloPendientes = !adminChoferesSoloPendientes;
    e.currentTarget.setAttribute("aria-expanded", String(adminChoferesSoloPendientes));
    e.currentTarget.innerHTML = adminChoferesSoloPendientes
      ? '<i data-lucide="x"></i>Ver todos'
      : '<i data-lucide="filter"></i>Ver solo pendientes';
    lucide.createIcons();
    renderAdminChoferes();
  });

  document.getElementById("buscar-admin-choferes").addEventListener("input", (e)=>{
    adminChoferesSearch = e.target.value.toLowerCase();
    renderAdminChoferes();
  });


  // ----- Modal unificado "Agregar/Editar repartidor" + Turnos -----
  // Pedido 2026-12-09 (2da vuelta): los turnos NO van en un botón/modal
  // aparte -- van DEBAJO de los campos fijos, en el mismo modal de
  // edición: 3 campos (Turno/Zona/Localidades) + botón "Agregar" (ícono
  // solo, en la misma fila), y la lista de turnos ya cargados debajo, con
  // editar/eliminar por fila.
  // Pedido 2026-12-09 (2da vuelta): el modal de "Agregar repartidor" NO
  // puede mostrar menos secciones que el de "Editar" -- antes la sección
  // de Turnos se ocultaba al dar de alta porque `choferes_roster_turno.
  // chofer_id` es FK y todavía no hay `id`. Se resuelve manejando los
  // turnos en un ARRAY LOCAL (`turnosModalChofer`, nunca toca la base
  // directamente) y recién escribiéndolos a `choferes_roster_turno` al
  // tocar "Guardar" del modal entero -- en alta, se insertan junto con el
  // repartidor recién creado; en edición, se comparan contra
  // `turnosOriginalesModalChofer` (la foto de cuando se abrió el modal)
  // para mandar solo los inserts/updates/deletes que correspondan.
  let choferModalId = null; // null = alta nueva
  let turnosModalChofer = []; // [{id, turno, zona, localidades, modo_pago_colecta}] -- id numérico (ya en la base) o "tmp<n>" (agregado en esta sesión del modal)
  // Módulo Colectas (pedido 2026-12-09/10): modo de pago de colectas, por
  // chofer/turno -- no varía colecta por colecta para un mismo chofer.
  const MODO_PAGO_COLECTA_LABEL = { dia: "Por día", punto: "Por punto" };
  let turnosOriginalesModalChofer = []; // foto de los turnos tal cual estaban al abrir (solo edición), para diffear al Guardar
  let turnoEditandoIndex = null; // índice en turnosModalChofer, null = modo "agregar"
  let contadorTmpTurno = 0;

  function inicializarCombosModalChofer(){
    const liVehiculo = abmVehiculos.obtenerActivos().map(v => `<li data-valor="${v}">${v}</li>`).join("");
    document.querySelector("#modal-chofer-vehiculo .combo-filtro-lista").innerHTML = `<li data-valor="" aria-selected="true">Elegir…</li>` + liVehiculo;
    const liTurno = abmTurnos.obtenerActivos().map(t => `<li data-valor="${t}">${t}</li>`).join("");
    document.querySelector("#modal-chofer-turno-turno .combo-filtro-lista").innerHTML = `<li data-valor="" aria-selected="true">Elegir…</li>` + liTurno;
    const liZona = abmZonas.obtenerActivos().map(z => `<li data-valor="${z}">${z}</li>`).join("");
    document.querySelector("#modal-chofer-turno-zona .combo-filtro-lista").innerHTML = `<li data-valor="" aria-selected="true">Elegir…</li>` + liZona;
    document.querySelector("#modal-chofer-turno-localidades .lista-multiselect").innerHTML = abmLocalidades.obtenerActivos().map(l => `
      <label class="check-columna" data-texto="${l.toLowerCase().replace(/"/g, "&quot;")}"><input type="checkbox" value="${l}" /> ${l}</label>
    `).join("") || '<span class="sin-datos">Sin localidades cargadas.</span>';

    crearComboGenerico("modal-chofer-vehiculo", (valor)=>{ document.getElementById("modal-chofer-vehiculo").dataset.valorActual = valor; });
    crearComboGenerico("modal-chofer-turno-turno", (valor)=>{ document.getElementById("modal-chofer-turno-turno").dataset.valorActual = valor; });
    crearComboGenerico("modal-chofer-turno-zona", (valor)=>{ document.getElementById("modal-chofer-turno-zona").dataset.valorActual = valor; });
    crearMultiSelectGenerico("modal-chofer-turno-localidades");
  }

  function fijarValorCombo(contId, valor, textoVacio){
    const cont = document.getElementById(contId);
    cont.dataset.valorActual = valor || "";
    const btn = cont.querySelector(".combo-filtro-btn");
    const li = cont.querySelector(`.combo-filtro-lista li[data-valor="${valor || ""}"]`);
    btn.textContent = valor ? (li ? li.textContent : valor) : textoVacio;
    cont.querySelectorAll(".combo-filtro-lista li").forEach(x => x.setAttribute("aria-selected", String(x.dataset.valor === (valor || ""))));
  }
  function fijarValorMultiselect(contId, valorCsv){
    const cont = document.getElementById(contId);
    const seleccionados = new Set((valorCsv || "").split(",").map(s => s.trim()).filter(Boolean));
    cont.querySelectorAll('input[type="checkbox"]').forEach(chk => { chk.checked = seleccionados.has(chk.value); });
    cont.dataset.valorActual = [...seleccionados].join(", ");
    cont.querySelector(".combo-filtro-btn").textContent = seleccionados.size ? [...seleccionados].join(", ") : "Elegir…";
  }

  function resetearFormularioTurno(){
    turnoEditandoIndex = null;
    fijarValorCombo("modal-chofer-turno-turno", "", "Elegir…");
    fijarValorCombo("modal-chofer-turno-zona", "", "Elegir…");
    fijarValorMultiselect("modal-chofer-turno-localidades", "");
    document.getElementById("modal-chofer-turno-modo-pago-colecta").value = "";
    document.getElementById("btn-agregar-turno-modal-chofer").innerHTML = '<i data-lucide="plus"></i>';
    document.getElementById("btn-agregar-turno-modal-chofer").title = "Agregar turno";
    document.getElementById("btn-cancelar-edicion-turno-modal-chofer").hidden = true;
    lucide.createIcons();
  }

  function renderTurnosModalChofer(){
    const tbody = document.getElementById("tabla-turnos-modal-chofer");
    if(!turnosModalChofer.length){
      tbody.innerHTML = `<tr><td colspan="5" class="sin-datos">Sin turnos cargados.</td></tr>`;
      return;
    }
    tbody.innerHTML = turnosModalChofer.map(t => `
      <tr data-id="${t.id}">
        <td>${t.turno}</td>
        <td>${t.zona ? tituloTexto(t.zona) : "—"}</td>
        <td>${t.localidades ? tituloTexto(t.localidades) : "—"}</td>
        <td>${MODO_PAGO_COLECTA_LABEL[t.modo_pago_colecta] || "—"}</td>
        <td class="col-opciones">
          <span class="opciones-fila">
            <button type="button" class="btn-icono-chico editar-turno" data-id="${t.id}" title="Editar"><i data-lucide="pencil"></i></button>
            <button type="button" class="btn-icono-chico borrar-turno" data-id="${t.id}" title="Borrar"><i data-lucide="trash-2"></i></button>
          </span>
        </td>
      </tr>
    `).join("");
    lucide.createIcons();
  }

  // Normaliza un teléfono argentino al formato que necesitan los links de
  // WhatsApp "click to chat" (wa.me) -- pedido 2026-12-18. Ojo, esto es
  // contraintuitivo: un contacto guardado en el teléfono se ve como
  // "+54 9 11 ...", pero wa.me para Argentina pide el número SIN ese "9"
  // (54 + código de área sin 0 + número sin 15) -- si se deja el "9",
  // WhatsApp no reconoce el número y lo confunde con el de OTRO país (se
  // vio con un número real que mostraba "+591..." -- Bolivia -- en vez de
  // avisar que faltaba el formato correcto). Documentado por la comunidad
  // como una particularidad real de WhatsApp para Argentina, no un bug de
  // acá.
  function normalizarTelefonoWhatsapp(crudo){
    let d = (crudo || "").replace(/[^0-9]/g, "");
    if(!d) return "";
    if(d.startsWith("0")) d = d.replace(/^0+/, "");
    let resto = d.startsWith("54") ? d.slice(2) : d;
    if(resto.startsWith("15")) resto = resto.slice(2);
    if(resto.startsWith("9")) resto = resto.slice(1);
    return "54" + resto;
  }
  function actualizarPreviewTelefonoModalChofer(){
    const crudo = document.getElementById("modal-chofer-telefono").value;
    const preview = document.getElementById("modal-chofer-telefono-preview");
    preview.textContent = crudo.trim() ? `Se guarda como: +${normalizarTelefonoWhatsapp(crudo)} (sin el 9, así lo necesita WhatsApp)` : "";
  }
  document.getElementById("modal-chofer-telefono").addEventListener("input", actualizarPreviewTelefonoModalChofer);

  function abrirModalChofer(fila){
    choferModalId = fila ? fila.id : null;
    // Copias propias (nunca el array cacheado directo) -- así "Cancelar"
    // no deja ningún rastro de lo que se haya tocado en esta sesión del modal.
    turnosModalChofer = fila ? turnosDe(fila.id).map(t => ({ ...t })) : [];
    turnosOriginalesModalChofer = fila ? turnosDe(fila.id).map(t => ({ ...t })) : [];
    resetearFormularioTurno();

    document.getElementById("modal-chofer-titulo").textContent = fila ? `Editar repartidor — ${tituloNombre(fila.nombre)}` : "Agregar repartidor";
    document.getElementById("modal-chofer-nombre").value = fila ? (fila.nombre || "") : "";
    document.getElementById("modal-chofer-telefono").value = fila ? (fila.telefono || "") : "";
    actualizarPreviewTelefonoModalChofer();
    fijarValorCombo("modal-chofer-vehiculo", fila ? fila.tipo_vehiculo : "", "Elegir…");
    document.getElementById("modal-chofer-activo").checked = fila ? !!fila.activo : true;
    document.getElementById("modal-chofer-asiste-sabado").checked = fila ? !!fila.asiste_sabado : false;
    document.getElementById("modal-chofer-backup").checked = fila ? !!fila.es_backup : false;
    document.getElementById("modal-chofer-observaciones").value = fila ? (fila.observaciones || "") : "";

    // Misma sección de Turnos en alta y en edición -- el alta todavía no
    // tiene chofer_id, pero eso no importa acá (ver comentario arriba de
    // turnosModalChofer): recién se escribe a la base al tocar "Guardar".
    renderTurnosModalChofer();

    document.getElementById("modal-chofer").hidden = false;
  }
  document.getElementById("modal-chofer-cancelar").addEventListener("click", ()=>{
    document.getElementById("modal-chofer").hidden = true;
  });
  document.getElementById("modal-chofer").addEventListener("click", (e)=>{
    if(e.target.id === "modal-chofer") document.getElementById("modal-chofer").hidden = true;
  });

  document.getElementById("btn-agregar-chofer-roster").addEventListener("click", ()=>{
    abrirModalChofer(null);
  });

  // Compara turnosModalChofer contra la foto original y aplica solo lo
  // que cambió -- inserta los de id "tmp..." (nuevos en esta sesión del
  // modal), actualiza los que cambiaron de valor, borra los originales
  // que ya no están en la lista final. Devuelve la lista final con ids
  // reales (los "tmp..." reemplazados por el id que les dio la base).
  async function sincronizarTurnos(choferId, finales, originales){
    const nuevos = finales.filter(t => String(t.id).startsWith("tmp"));
    const idsFinales = new Set(finales.map(t => t.id));
    const aBorrar = originales.filter(o => !idsFinales.has(o.id));
    const actualizados = finales.filter(t => {
      if(String(t.id).startsWith("tmp")) return false;
      const original = originales.find(o => o.id === t.id);
      return original && (original.turno !== t.turno || original.zona !== t.zona || original.localidades !== t.localidades || original.modo_pago_colecta !== t.modo_pago_colecta);
    });

    if(aBorrar.length){
      const { error } = await sb.from("choferes_roster_turno").delete().in("id", aBorrar.map(t => t.id));
      if(error) return { error };
    }
    for(const t of actualizados){
      const { error } = await sb.from("choferes_roster_turno").update({ turno: t.turno, zona: t.zona, localidades: t.localidades, modo_pago_colecta: t.modo_pago_colecta }).eq("id", t.id);
      if(error) return { error };
    }
    let insertados = [];
    if(nuevos.length){
      const payload = nuevos.map((t, i) => ({ chofer_id: choferId, turno: t.turno, zona: t.zona, localidades: t.localidades, modo_pago_colecta: t.modo_pago_colecta, orden: originales.length + i }));
      const { data, error } = await sb.from("choferes_roster_turno").insert(payload).select();
      if(error) return { error };
      insertados = data;
    }

    const porId = new Map(finales.filter(t => !String(t.id).startsWith("tmp")).map(t => {
      const act = actualizados.find(a => a.id === t.id);
      return [t.id, act || t];
    }));
    let i = 0;
    const final = finales.map(t => String(t.id).startsWith("tmp") ? insertados[i++] : porId.get(t.id));
    return { data: final };
  }

  document.getElementById("modal-chofer-guardar").addEventListener("click", async ()=>{
    const vals = {
      nombre: document.getElementById("modal-chofer-nombre").value.trim(),
      telefono: normalizarTelefonoWhatsapp(document.getElementById("modal-chofer-telefono").value) || null,
      tipo_vehiculo: document.getElementById("modal-chofer-vehiculo").dataset.valorActual || null,
      activo: document.getElementById("modal-chofer-activo").checked,
      asiste_sabado: document.getElementById("modal-chofer-asiste-sabado").checked,
      es_backup: document.getElementById("modal-chofer-backup").checked,
      observaciones: document.getElementById("modal-chofer-observaciones").value.trim() || null,
    };
    if(!vals.nombre){ await mostrarAviso("El nombre es obligatorio."); return; }

    if(choferModalId == null){
      const { data, error } = await sb.from("choferes_roster").insert(vals).select().single();
      if(error){ console.error(error); await mostrarAviso("No se pudo agregar (¿ya existe ese nombre?)."); return; }
      adminChoferesData.push(data);

      if(turnosModalChofer.length){
        const payload = turnosModalChofer.map((t, i) => ({ chofer_id: data.id, turno: t.turno, zona: t.zona, localidades: t.localidades, modo_pago_colecta: t.modo_pago_colecta, orden: i }));
        const { data: turnosInsertados, error: errorTurnos } = await sb.from("choferes_roster_turno").insert(payload).select();
        if(errorTurnos){ console.error(errorTurnos); await mostrarAviso("El repartidor se creó, pero no se pudieron guardar sus turnos -- agregalos editándolo."); }
        else adminChoferesTurnos[data.id] = turnosInsertados;
      }

      document.getElementById("modal-chofer").hidden = true;
      renderAdminChoferes();
      return;
    }

    const fila = adminChoferesData.find(f => f.id === choferModalId);
    // Si vino pendiente de completar (alta automática desde Lightdata, ver
    // integracion_usuarios_lightdata.md) y ya se cargó vehículo + al menos
    // un turno con zona/localidades, se destraba sola.
    const turnosCompletos = turnosModalChofer.some(t => t.zona && t.localidades);
    if(fila.pendiente_completar && vals.tipo_vehiculo && turnosCompletos) vals.pendiente_completar = false;

    const { error } = await sb.from("choferes_roster").update(vals).eq("id", choferModalId);
    if(error){ await mostrarAviso("No se pudo guardar."); return; }
    Object.assign(fila, vals);

    const { data: turnosFinales, error: errorTurnos } = await sincronizarTurnos(choferModalId, turnosModalChofer, turnosOriginalesModalChofer);
    if(errorTurnos){ console.error(errorTurnos); await mostrarAviso("Se guardaron los datos del repartidor, pero no todos los cambios de turnos -- revisalos de nuevo."); }
    else adminChoferesTurnos[choferModalId] = turnosFinales;

    document.getElementById("modal-chofer").hidden = true;
    renderAdminChoferes();
    actualizarAvisoChoferesPendientes();
  });

  document.getElementById("btn-agregar-turno-modal-chofer").addEventListener("click", async ()=>{
    const turno = document.getElementById("modal-chofer-turno-turno").dataset.valorActual || "";
    const zona = document.getElementById("modal-chofer-turno-zona").dataset.valorActual || null;
    const localidades = document.getElementById("modal-chofer-turno-localidades").dataset.valorActual || null;
    const modo_pago_colecta = document.getElementById("modal-chofer-turno-modo-pago-colecta").value || null;
    if(!turno){ await mostrarAviso("El turno es obligatorio."); return; }

    // Bug real 2026-12-12: sin este chequeo, un doble clic acá (o volver a
    // elegir el mismo horario sin querer) cargaba el mismo turno 2-3 veces
    // para el mismo chofer -- "Cargar repartidores" de Asistencia genera 1
    // fila de asistencia_diaria por turno, así que el duplicado rompía ESE
    // insert entero (clave fecha+nombre+turno repetida dentro del mismo
    // lote, 409 de Postgres). Ver migración 2026-12-12_unique_choferes_
    // roster_turno.sql para la barrera equivalente en la base.
    const yaExiste = turnosModalChofer.some((t, i) => t.turno === turno && i !== turnoEditandoIndex);
    if(yaExiste){ await mostrarAviso("Ese turno ya está cargado para este repartidor."); return; }

    if(turnoEditandoIndex == null){
      turnosModalChofer.push({ id: `tmp${++contadorTmpTurno}`, turno, zona, localidades, modo_pago_colecta });
    } else {
      turnosModalChofer[turnoEditandoIndex] = { ...turnosModalChofer[turnoEditandoIndex], turno, zona, localidades, modo_pago_colecta };
    }
    resetearFormularioTurno();
    renderTurnosModalChofer();
  });

  document.getElementById("btn-cancelar-edicion-turno-modal-chofer").addEventListener("click", resetearFormularioTurno);

  document.getElementById("tabla-turnos-modal-chofer").addEventListener("click", (e)=>{
    const btnEditar = e.target.closest(".btn-icono-chico.editar-turno");
    const btnBorrar = e.target.closest(".btn-icono-chico.borrar-turno");
    if(btnEditar){
      const idStr = btnEditar.dataset.id;
      const index = turnosModalChofer.findIndex(t => String(t.id) === idStr);
      const fila = turnosModalChofer[index];
      turnoEditandoIndex = index;
      fijarValorCombo("modal-chofer-turno-turno", fila.turno, "Elegir…");
      fijarValorCombo("modal-chofer-turno-zona", fila.zona, "Elegir…");
      fijarValorMultiselect("modal-chofer-turno-localidades", fila.localidades);
      document.getElementById("modal-chofer-turno-modo-pago-colecta").value = fila.modo_pago_colecta || "";
      document.getElementById("btn-agregar-turno-modal-chofer").innerHTML = '<i data-lucide="check"></i>';
      document.getElementById("btn-agregar-turno-modal-chofer").title = "Guardar cambios de este turno";
      document.getElementById("btn-cancelar-edicion-turno-modal-chofer").hidden = false;
      lucide.createIcons();
    }
    if(btnBorrar){
      const idStr = btnBorrar.dataset.id;
      const index = turnosModalChofer.findIndex(t => String(t.id) === idStr);
      turnosModalChofer.splice(index, 1);
      if(turnoEditandoIndex === index) resetearFormularioTurno();
      renderTurnosModalChofer();
    }
  });

  document.getElementById("tabla-admin-choferes").addEventListener("click", async (e)=>{
    const btnVer = e.target.closest(".btn-icono-chico.ver");
    const btnEditar = e.target.closest(".btn-icono-chico.editar");
    const btnBorrar = e.target.closest(".btn-icono-chico.borrar");
    if(btnVer){
      abrirDetalleChofer(Number(btnVer.dataset.id));
    }
    if(btnEditar){
      abrirModalChofer(adminChoferesData.find(f => f.id === Number(btnEditar.dataset.id)));
    }
    if(btnBorrar){
      const id = Number(btnBorrar.dataset.id);
      if(!(await mostrarConfirmacion("¿Borrar este repartidor del roster? No se puede deshacer."))) return;
      const { error } = await sb.from("choferes_roster").delete().eq("id", id);
      if(error){ await mostrarAviso("No se pudo borrar."); return; }
      adminChoferesData = adminChoferesData.filter(f => f.id !== id);
      delete adminChoferesTurnos[id]; // los hijos ya se borraron solos en la base (on delete cascade)
      renderAdminChoferes();
      actualizarAvisoChoferesPendientes();
    }
  });
