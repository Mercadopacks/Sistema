// Configuración > Clientes: listado de clientes de Lightdata (solo lectura),
// detalle con cuentas asociadas, y Precios por cliente (precios_cliente /
// _envio / _flete). La gestión de Dirección y días de colecta
// (clientes_colectas) se sacó de acá el 2026-12-15 — ahora vive entera en
// Colectas · Planificación (js/pantallas/colectas-planificacion.js).
// Viene de index.html (Etapa 5a de migración a ES Modules, 2026-11-25).
// Usa el global "lucide" cargado por CDN en index.html.
import { sb } from "../core/supabase.js";
import { formatearMoneda, parsearMoneda } from "../core/formato.js";
import { mostrarAviso, mostrarConfirmacion } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico, agregarOpcionesCombo } from "../ui/combos.js";
import { abmCordones, abmTamanosPaquete } from "./abm-simple.js";
import { nombreCliente } from "../core/catalogos.js";
import { limpiarDireccionGeocoding, geocodificarEnArgentina } from "../ui/geocoding.js";
import { tituloTexto } from "../core/formato.js";

  // ----- Clientes (pedido 2026-11-20) -----
  // Solo lectura: los datos vienen de Lightdata (sincronizados por
  // scripts/ingesta_lightdata/sincronizar_clientes_lightdata.py), no se
  // dan de alta ni editan acá. `conteoCuentasPorCliente` se arma en memoria al
  // cargar para no pedir las cuentas de vuelta en cada "Ver detalle".
  let adminClientesData = [];
  let adminClientesBusqueda = "";
  // Pedido 2026-11-27: botón "Filtrar" (mismo estilo/funcionalidad que Repartidores).
  let filtroHabilitado = "", filtroTipoServicio = "";
  // Solo la CANTIDAD de cuentas por cliente se carga de entrada (columna
  // liviana, un solo `did_cliente` por fila) — las 496 filas completas
  // (con las 7 columnas de IDs externos) se piden recién al abrir el
  // detalle de UN cliente puntual, no de los 296 de la lista entera.
  // Ver reglas_de_negocio.md sección 1, Regla de "consultar lo que se
  // necesita" (2026-11-21).
  let conteoCuentasPorCliente = {}; // did_cliente -> cantidad
  let adminClientesCargado = false; // mismo criterio de caching de arriba

  const TIPO_CUENTA_LABEL = {
    1: "MercadoLibre", 2: "Tienda Nube", 3: "Shopify", 4: "WooCommerce",
  };
  function labelTipoCuenta(t){ return TIPO_CUENTA_LABEL[t] || `Tipo ${t}`; }
  function idsDeCuenta(c){
    // Pedido 2026-11-23: el ID de vendedor de ML no dice nada por sí solo
    // — se muestra el username (ml_user), que sí es identificable a
    // simple vista. Se mantiene el ID como respaldo solo si la cuenta no
    // tiene username cargado todavía.
    return [
      (c.ml_user || c.ml_id_vendedor) && `ML: ${c.ml_user || c.ml_id_vendedor}`,
      c.tn_id && `TN: ${c.tn_id}`,
      c.shop_url && `Shopify: ${c.shop_url}`,
      c.woo_web && `WooCommerce: ${c.woo_web}`,
      c.vtex_url && `VTEX: ${c.vtex_url}`,
      c.pre_url && `PrestaShop: ${c.pre_url}`,
      c.fala_url && `Falabella: ${c.fala_url}`,
    ].filter(Boolean).join(", ") || "—";
  }

  export async function cargarAdminClientes(){
    if(adminClientesCargado){ renderAdminClientes(); return; }
    const [{ data, error }, { data: cuentas, error: errCuentas }, { data: cabeceras, error: errCab }] = await Promise.all([
      sb.from("lightdata_clientes").select("did,codigo,nombre_fantasia,razon_social,habilitado").order("nombre_fantasia"),
      sb.from("lightdata_cuentas").select("did_cliente"),
      sb.from("precios_cliente").select("did_cliente,tipo_servicio,actualizado_en").is("vigente_hasta", null),
    ]);
    if(error){ console.error("Error cargando lightdata_clientes:", error); return; }
    if(errCuentas) console.error("Error cargando lightdata_cuentas:", errCuentas);
    if(errCab) console.error("Error cargando precios_cliente:", errCab);
    adminClientesData = data || [];
    conteoCuentasPorCliente = {};
    (cuentas || []).forEach(c => { conteoCuentasPorCliente[c.did_cliente] = (conteoCuentasPorCliente[c.did_cliente] || 0) + 1; });
    preciosClienteCabeceraPorDid = {};
    (cabeceras || []).forEach(c => { preciosClienteCabeceraPorDid[c.did_cliente] = c; });
    adminClientesCargado = true;
    renderAdminClientes();
  }

  // Reusado por js/pantallas/colectas-planificacion.js (misma lista de
  // clientes habilitados, sin volver a pedirla a Supabase).
  export function obtenerAdminClientesData(){
    return adminClientesData;
  }

  function renderAdminClientes(){
    const q = adminClientesBusqueda;
    let filas = adminClientesData;
    if(q){
      filas = filas.filter(c =>
        (c.nombre_fantasia || "").toLowerCase().includes(q) ||
        (c.codigo || "").toLowerCase().includes(q)
      );
    }
    if(filtroHabilitado) filas = filas.filter(c => (filtroHabilitado === "si") === !!c.habilitado);
    if(filtroTipoServicio){
      filas = filas.filter(c => {
        const cab = preciosClienteCabeceraPorDid[c.did];
        return filtroTipoServicio === "sin-configurar" ? !cab : (cab && cab.tipo_servicio === filtroTipoServicio);
      });
    }
    const tbody = document.getElementById("tabla-admin-clientes");
    if(!filas.length){
      tbody.innerHTML = `<tr><td colspan="7" class="sin-datos">Sin clientes cargados — ¿corrió ya sincronizar_clientes_lightdata.py?</td></tr>`;
      return;
    }
    tbody.innerHTML = filas.map(c => {
      const cab = preciosClienteCabeceraPorDid[c.did];
      return `
      <tr data-id="${c.did}" class="${c.habilitado ? "" : "fila-inactiva"}">
        <td>${c.codigo || "—"}</td>
        <td>${c.nombre_fantasia || "—"}</td>
        <td class="texto-muted">${c.razon_social || "—"}</td>
        <td>${c.habilitado ? '<span class="badge verde">Sí</span>' : '<span class="badge gris">No</span>'}</td>
        <td>${conteoCuentasPorCliente[c.did] || 0}</td>
        <td>${cab ? labelTipoServicioPrecio(cab.tipo_servicio) : '<span class="texto-muted">Sin configurar</span>'}</td>
        <td class="col-opciones">
          <span class="opciones-fila">
            <button type="button" class="btn-icono-chico editar-cliente" data-did="${c.did}" title="Editar"><i data-lucide="pencil"></i></button>
          </span>
        </td>
      </tr>
    `;
    }).join("");
    lucide.createIcons();
  }

  document.getElementById("buscar-admin-clientes").addEventListener("input", (e)=>{
    adminClientesBusqueda = e.target.value.trim().toLowerCase();
    renderAdminClientes();
  });
  crearPopoverGenerico("popover-filtros-admin-clientes");
  crearComboGenerico("combo-habilitado-admin-clientes", (valor)=>{ filtroHabilitado = valor; renderAdminClientes(); });
  crearComboGenerico("combo-tipo-servicio-admin-clientes", (valor)=>{ filtroTipoServicio = valor; renderAdminClientes(); });

  // ----- Modal "Editar cliente" (pedido 2026-12-18): un único botón de
  // Opciones abre un modal con 3 pestañas (Detalle/Precios/Sucursales) en
  // vez de los 2 botones separados que había antes ("Ver detalle" +
  // "Configurar precios"). No se agregó Activar/Inactivar: el usuario
  // confirmó que ese estado sigue viniendo 100% de Lightdata, sin
  // override manual — ver habilitado en la pestaña Detalle, de solo
  // lectura.
  let editarClienteAbriendoDid = null;

  function cambiarTabCliente(tab){
    document.querySelectorAll(".tab-modal-cliente").forEach(b => b.classList.toggle("activo", b.dataset.tab === tab));
    document.querySelectorAll(".tab-cuerpo-cliente").forEach(d => { d.hidden = d.dataset.tabCuerpo !== tab; });
    actualizarVisibilidadGuardarCliente();
  }
  document.querySelectorAll(".tab-modal-cliente").forEach(btn => {
    btn.addEventListener("click", () => cambiarTabCliente(btn.dataset.tab));
  });

  // Pedido 2026-12-18 (3ra vuelta): Sucursales ya no usa este botón -- cada
  // alta/edición se guarda al confirmar en su propio editor inline (ver
  // abrirEditorSucursal más abajo), así que el único "Guardar" del pie del
  // modal vuelve a aplicar solo a Precios (en Detalle no hay nada editable).
  function tabActivaCliente(){
    return document.querySelector(".tab-modal-cliente.activo")?.dataset.tab;
  }
  function actualizarVisibilidadGuardarCliente(){
    const tab = tabActivaCliente();
    // Pedido 2026-12-19: con el editor inline de sucursal abierto (su propio
    // Cancelar/Guardar al pie), el "Cerrar" general del modal queda
    // redundante y confunde -- se oculta el pie entero mientras ese editor
    // está abierto.
    const editorSucursalAbierto = tab === "sucursales" && document.getElementById("sucursales-cliente-vista-editar").hidden === false;
    document.getElementById("modal-editar-cliente-pie").hidden = editorSucursalAbierto;
    document.getElementById("modal-editar-cliente-guardar").hidden = tab !== "precios";
  }

  async function abrirEditarCliente(did){
    did = Number(did);
    const c = adminClientesData.find(x => String(x.did) === String(did));
    if(!c) return;
    editarClienteAbriendoDid = did;
    document.getElementById("modal-editar-cliente-titulo").textContent = `Cliente — ${c.nombre_fantasia || c.did}`;
    cambiarTabCliente("detalle");
    document.getElementById("modal-editar-cliente").hidden = false;
    await Promise.all([
      renderDetalleCliente(c),
      abrirPreciosCliente(did),
      cargarSucursalesCliente(did),
    ]);
  }
  document.getElementById("modal-editar-cliente-cerrar").addEventListener("click", ()=>{
    document.getElementById("modal-editar-cliente").hidden = true;
  });
  document.getElementById("modal-editar-cliente").addEventListener("click", (e)=>{
    if(e.target.id === "modal-editar-cliente") document.getElementById("modal-editar-cliente").hidden = true;
  });

  async function renderDetalleCliente(c){
    const campos = [
      { icono: "hash", label: "Código", valor: c.codigo || "—" },
      { icono: "building-2", label: "Nombre de fantasía", valor: c.nombre_fantasia || "—" },
      { icono: "file-text", label: "Razón social", valor: c.razon_social || "—" },
      { icono: "check-circle-2", label: "Habilitado", valor: c.habilitado ? "Sí" : "No" },
    ];
    document.getElementById("modal-detalle-cliente-cuerpo").innerHTML = `
      <div class="grid-detalle-compacto">
        ${campos.map(c => `
          <div class="campo-detalle">
            <span class="campo-detalle-label"><i data-lucide="${c.icono}"></i>${c.label}</span>
            <span class="campo-detalle-valor">${c.valor}</span>
          </div>
        `).join("")}
      </div>
      <h4 style="margin:18px 0 8px;">Cuentas asociadas</h4>
      <div class="tabla-scroll tabla-cuentas-cliente-scroll"><p class="sin-datos">Cargando…</p></div>
    `;
    lucide.createIcons();

    // Las cuentas completas (7 columnas de IDs externos) se piden recién
    // acá, para ESTE cliente puntual — no en cargarAdminClientes() para
    // los 296 clientes de la lista (ver Regla de consultas en
    // reglas_de_negocio.md, 2026-11-21).
    const { data: cuentas, error } = await sb.from("lightdata_cuentas").select("*").eq("did_cliente", c.did);
    if(error) console.error("Error cargando cuentas del cliente:", error);
    const tablaCuentas = (cuentas || []).length ? `
      <table style="margin-top:10px;">
        <thead><tr><th>Integración</th><th>IDs</th></tr></thead>
        <tbody>
          ${cuentas.map(cu => `<tr><td>${labelTipoCuenta(cu.tipo_cuenta)}</td><td>${idsDeCuenta(cu)}</td></tr>`).join("")}
        </tbody>
      </table>
    ` : `<p class="sin-datos">Sin cuentas asociadas.</p>`;
    const contCuentas = document.querySelector("#modal-detalle-cliente-cuerpo .tabla-cuentas-cliente-scroll");
    if(contCuentas) contCuentas.innerHTML = tablaCuentas;
  }

  // ----- Precios por cliente (pedido 2026-11-20, movido AL módulo de
  // Clientes el 2026-11-21 — el usuario pidió que viva ahí, ya que el
  // precio se asocia 1 a 1 con cada cliente, no en una sección aparte):
  // tarifario de Última milla / Fulfillment — matriz de envíos (tamaño ×
  // cordón), flete por cordón, y para Fulfillment el precio unitario de
  // depósito (por pallet) y despacho (por envío); la CANTIDAD de
  // pallets/envíos se calcula después, en la liquidación — acá solo se
  // cargan los precios. `preciosClienteCabeceraPorDid` se llena en
  // cargarAdminClientes() junto con el resto de los datos del cliente.
  let preciosClienteCabeceraPorDid = {};
  let preciosClienteAbriendoDid = null;

  function labelTipoServicioPrecio(t){
    return t === "fulfillment" ? "Fulfillment" : "Última milla";
  }

  function actualizarVisibilidadFulfillment(){
    const tipo = document.getElementById("combo-precios-cliente-tipo-servicio").dataset.valorActual;
    document.getElementById("precios-cliente-fulfillment-campos").hidden = tipo !== "fulfillment";
  }
  crearComboGenerico("combo-precios-cliente-tipo-servicio", (valor)=>{
    document.getElementById("combo-precios-cliente-tipo-servicio").dataset.valorActual = valor;
    actualizarVisibilidadFulfillment();
  });

  async function abrirPreciosCliente(did){
    const cliente = adminClientesData.find(c => c.did === did);
    if(!cliente) return;
    preciosClienteAbriendoDid = did;
    await Promise.all([abmCordones.cargar(), abmTamanosPaquete.cargar()]);
    const cordones = abmCordones.obtenerActivosConId();
    const tamanos = abmTamanosPaquete.obtenerActivosConId();
    // De cara al cliente solo se manejan 2 categorías de tamaño: "Pequeños"
    // y "Grandes" (Grandes agrupa los tamaños reales Mediano Y Grande —
    // esos 2 siguen existiendo tal cual para Repartidores/Picking, acá
    // solo se unifican al mostrar/cargar el precio). Ver migración
    // 2026-11-25_tamanos_cliente_pequeno_grande.sql.
    const idPorNombreTamano = Object.fromEntries(tamanos.map(t => [t.texto, t.valor]));
    const categoriasCliente = [
      { texto: "Pequeños", ids: [idPorNombreTamano["Pequeño"]].filter(v => v != null) },
      { texto: "Grandes", ids: [idPorNombreTamano["Mediano"], idPorNombreTamano["Grande"]].filter(v => v != null) },
    ];

    const { data: cab } = await sb.from("precios_cliente").select("*").eq("did_cliente", did).is("vigente_hasta", null).maybeSingle();
    let envios = [], flete = [];
    if(cab){
      const [{ data: e }, { data: f }] = await Promise.all([
        sb.from("precios_cliente_envio").select("*").eq("precios_cliente_id", cab.id),
        sb.from("precios_cliente_flete").select("*").eq("precios_cliente_id", cab.id),
      ]);
      envios = e || []; flete = f || [];
    }
    const precioEnvioCategoria = (categoria, cordonId) => {
      for(const tamanoId of categoria.ids){
        const f = envios.find(x => x.tamano_paquete_id === tamanoId && x.cordon_id === cordonId);
        if(f) return formatearMoneda(f.precio);
      }
      return formatearMoneda(null);
    };
    const precioFlete = (cordonId) => {
      const f = flete.find(x => x.cordon_id === cordonId);
      return formatearMoneda(f ? f.precio : null);
    };

    const tipoServicio = cab ? cab.tipo_servicio : "ultima_milla";
    const comboTipo = document.getElementById("combo-precios-cliente-tipo-servicio");
    comboTipo.dataset.valorActual = tipoServicio;
    comboTipo.querySelector(".combo-filtro-btn").textContent = labelTipoServicioPrecio(tipoServicio);
    comboTipo.querySelectorAll("li").forEach(li => li.setAttribute("aria-selected", String(li.dataset.valor === tipoServicio)));
    actualizarVisibilidadFulfillment();

    document.getElementById("modal-precios-cliente-deposito").value = formatearMoneda(cab ? cab.precio_deposito_pallet : null);
    document.getElementById("modal-precios-cliente-despacho").value = formatearMoneda(cab ? cab.precio_despacho_envio : null);
    document.getElementById("modal-precios-cliente-turbo").value = formatearMoneda(cab ? cab.precio_turbo_envio : null);
    document.getElementById("modal-precios-cliente-colecta").value = formatearMoneda(cab ? cab.precio_colecta : null);

    if(!cordones.length || !tamanos.length || categoriasCliente.some(cat => !cat.ids.length)){
      document.getElementById("precios-cliente-matriz-envios").innerHTML = `<p class="sin-datos">Cargá los Tamaños de paquete (Pequeño, Mediano y Grande) y al menos un Cordón en Configuración antes de armar el tarifario.</p>`;
    } else {
      document.getElementById("precios-cliente-matriz-envios").innerHTML = `
        <table>
          <thead><tr><th>Tipo \\ Cordón</th>${cordones.map(c => `<th>${c.texto}</th>`).join("")}</tr></thead>
          <tbody>
            ${categoriasCliente.map(cat => `
              <tr>
                <td>${cat.texto}</td>
                ${cordones.map(c => `<td><input type="text" inputmode="decimal" class="cel-input input-moneda precio-envio-input" data-tamanos="${cat.ids.join(",")}" data-cordon="${c.valor}" value="${precioEnvioCategoria(cat, c.valor)}" /></td>`).join("")}
              </tr>
            `).join("")}
            <tr>
              <td>Flete</td>
              ${cordones.map(c => `<td><input type="text" inputmode="decimal" class="cel-input input-moneda precio-flete-input" data-cordon="${c.valor}" value="${precioFlete(c.valor)}" /></td>`).join("")}
            </tr>
          </tbody>
        </table>
      `;
    }
  }

  // Reformatea a "$ 0.000,00" al salir del campo (delegado en el modal
  // porque los inputs de la matriz se arman dinámicamente en cada
  // apertura — ver Regla 7 de sección 1). Mientras se está escribiendo
  // se deja el valor tal cual lo tipea la persona, reformatear en cada
  // tecla saltaría el cursor al final todo el tiempo.
  document.getElementById("modal-editar-cliente").addEventListener("focusout", (e)=>{
    if(e.target.classList && e.target.classList.contains("input-moneda")){
      e.target.value = formatearMoneda(parsearMoneda(e.target.value));
    }
  });

  async function guardarPreciosCliente(){
    const did = preciosClienteAbriendoDid;
    if(!did) return;
    {
      const tipoServicio = document.getElementById("combo-precios-cliente-tipo-servicio").dataset.valorActual || "ultima_milla";
      const deposito = parsearMoneda(document.getElementById("modal-precios-cliente-deposito").value);
      const despacho = parsearMoneda(document.getElementById("modal-precios-cliente-despacho").value);
      const turbo = parsearMoneda(document.getElementById("modal-precios-cliente-turbo").value);
      const colecta = parsearMoneda(document.getElementById("modal-precios-cliente-colecta").value);

      // Pedido 2026-12-06 (historial de precios): un precio nunca se pisa
      // ni se borra -- cada guardado CIERRA la generación vigente
      // (vigente_hasta=now()) y crea una fila nueva (nuevo id), con sus
      // propias filas de precios_cliente_envio/flete atadas para siempre a
      // ese id (nunca se actualizan ni se borran). Así cualquier cálculo
      // sobre una fecha pasada (liquidaciones, reportes) puede reconstruir
      // el precio que estaba vigente ese día, sin importar cuántas veces
      // se haya tocado el ABM después. Ver plan en
      // scripts/migraciones/2026-12-07_historial_precios_cliente.sql.
      const { data: cabVieja } = await sb.from("precios_cliente")
        .select("id").eq("did_cliente", did).is("vigente_hasta", null).maybeSingle();
      if(cabVieja){
        const { error: errCierre } = await sb.from("precios_cliente")
          .update({ vigente_hasta: new Date().toISOString() }).eq("id", cabVieja.id);
        if(errCierre){ console.error("Error cerrando la generación anterior de precios:", errCierre); await mostrarAviso("No se pudo guardar."); return; }
      }

      const { data: cab, error: errCab } = await sb.from("precios_cliente")
        .insert({
          did_cliente: did,
          tipo_servicio: tipoServicio,
          precio_deposito_pallet: deposito,
          precio_despacho_envio: despacho,
          precio_turbo_envio: turbo,
          precio_colecta: colecta,
          actualizado_en: new Date().toISOString(),
        })
        .select().single();
      if(errCab){ console.error("Error guardando precios_cliente:", errCab); await mostrarAviso("No se pudo guardar."); return; }

      const filasEnvio = [...document.querySelectorAll(".precio-envio-input")]
        .map(inp => ({ inp, precio: parsearMoneda(inp.value) }))
        .filter(x => x.precio != null)
        .flatMap(x => x.inp.dataset.tamanos.split(",").map(Number).map(tamanoId => ({ precios_cliente_id: cab.id, tamano_paquete_id: tamanoId, cordon_id: Number(x.inp.dataset.cordon), precio: x.precio })));
      const filasFlete = [...document.querySelectorAll(".precio-flete-input")]
        .map(inp => ({ inp, precio: parsearMoneda(inp.value) }))
        .filter(x => x.precio != null)
        .map(x => ({ precios_cliente_id: cab.id, cordon_id: Number(x.inp.dataset.cordon), precio: x.precio }));

      if(filasEnvio.length){
        const { error } = await sb.from("precios_cliente_envio").insert(filasEnvio);
        if(error){ console.error("Error guardando precios_cliente_envio:", error); await mostrarAviso("Se guardó la cabecera pero no toda la matriz de envíos."); }
      }
      if(filasFlete.length){
        const { error } = await sb.from("precios_cliente_flete").insert(filasFlete);
        if(error){ console.error("Error guardando precios_cliente_flete:", error); await mostrarAviso("Se guardó la cabecera pero no el flete."); }
      }

      preciosClienteCabeceraPorDid[did] = cab;
      renderAdminClientes();
    }
  }
  document.getElementById("tabla-admin-clientes").addEventListener("click", (e)=>{
    const btn = e.target.closest(".editar-cliente");
    if(btn) abrirEditarCliente(btn.dataset.did);
  });

  // ----- Sucursales por cliente (pedido 2026-12-18) -----
  // Pedido 2026-12-18 (3ra vuelta): nada de modal-sobre-modal -- "+" y el
  // lápiz de una fila existente abren un editor INLINE dentro de esta misma
  // pestaña (se oculta la lista, aparece el editor), nunca una ventana
  // nueva. Mapa chico (260px) a la derecha, campos a la izquierda -- nunca
  // ocupando toda la pantalla. Calle y Altura van separados (no una
  // Dirección libre) para que la búsqueda en el mapa sea más específica.
  // Cada alta/edición se guarda de forma inmediata al tocar "Guardar" de
  // este editor (no hay estado "pendiente" en la grilla ni guardado por
  // lote -- el único "Guardar" del pie del modal es solo para Precios).
  let sucursalesClienteData = [];
  let catalogoLocalidadesSucursal = null;
  let sucursalEditandoId = null;
  async function cargarCatalogoLocalidadesSucursal(){
    if(catalogoLocalidadesSucursal) return catalogoLocalidadesSucursal;
    const { data, error } = await sb.from("parametros_localidades").select("nombre").eq("activo", true).order("nombre");
    if(error){ console.error("Error cargando parametros_localidades:", error); catalogoLocalidadesSucursal = []; }
    else catalogoLocalidadesSucursal = (data || []).map(l => l.nombre);
    return catalogoLocalidadesSucursal;
  }

  async function cargarSucursalesCliente(did){
    await cargarCatalogoLocalidadesSucursal();
    const { data, error } = await sb.from("clientes_sucursales").select("*").eq("did_cliente", did).eq("activo", true).order("nombre");
    if(error){ console.error("Error cargando clientes_sucursales:", error); sucursalesClienteData = []; }
    else sucursalesClienteData = data || [];
    renderSucursalesCliente();
  }

  const CENTRO_BUENOS_AIRES_SUCURSAL = [-34.6, -58.45];
  let mapaSucursalCliente = null;
  let marcadorSucursalCliente = null;
  const comboLocalidadSucursal = document.getElementById("combo-localidad-sucursal-cliente");
  crearComboGenerico("combo-localidad-sucursal-cliente", (valor)=>{
    comboLocalidadSucursal.dataset.valorActual = valor;
  });
  function inicializarMapaSucursalSiHaceFalta(){
    if(mapaSucursalCliente) return;
    mapaSucursalCliente = L.map("mapa-sucursal-cliente");
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap",
      maxZoom: 19,
    }).addTo(mapaSucursalCliente);
    marcadorSucursalCliente = L.marker(CENTRO_BUENOS_AIRES_SUCURSAL, { draggable: true }).addTo(mapaSucursalCliente);
  }
  // División calle/altura solo para precargar el editor al abrir una
  // sucursal ya cargada (que guarda "direccion" como un único texto) --
  // heurística simple: el último token numérico es la altura.
  function separarCalleAltura(direccion){
    const m = (direccion || "").match(/^(.*?)[\s,]+(\d+)\s*$/);
    return m ? { calle: m[1].trim(), altura: m[2] } : { calle: direccion || "", altura: "" };
  }

  function abrirEditorSucursal(s){
    sucursalEditandoId = s ? s.id : null;
    document.getElementById("sucursales-cliente-editar-titulo").textContent = s ? "Editar sucursal" : "Agregar sucursal";
    document.getElementById("sucursal-cliente-nombre").value = s ? s.nombre : "";
    const { calle, altura } = separarCalleAltura(s ? s.direccion : "");
    document.getElementById("sucursal-cliente-calle").value = calle;
    document.getElementById("sucursal-cliente-altura").value = altura;
    document.getElementById("sucursal-cliente-aviso-busqueda").textContent = "";

    comboLocalidadSucursal.querySelector(".combo-filtro-lista").innerHTML = "";
    agregarOpcionesCombo("combo-localidad-sucursal-cliente", (catalogoLocalidadesSucursal || []).map(n => ({ valor: n, texto: tituloTexto(n) })));
    const localidad = s ? (s.localidad || "") : "";
    comboLocalidadSucursal.dataset.valorActual = localidad;
    comboLocalidadSucursal.querySelector(".combo-filtro-btn").textContent = localidad ? tituloTexto(localidad) : "Elegir…";

    document.getElementById("sucursales-cliente-vista-lista").hidden = true;
    document.getElementById("sucursales-cliente-vista-editar").hidden = false;
    actualizarVisibilidadGuardarCliente();

    inicializarMapaSucursalSiHaceFalta();
    setTimeout(()=>{
      mapaSucursalCliente.invalidateSize(); // el <div> mide 0 mientras estuvo hidden.
      const lat = s ? s.latitud : null, lng = s ? s.longitud : null;
      const centro = (lat != null && lng != null) ? [lat, lng] : CENTRO_BUENOS_AIRES_SUCURSAL;
      mapaSucursalCliente.setView(centro, lat != null ? 16 : 11);
      marcadorSucursalCliente.setLatLng(centro);
    }, 0);
  }
  function cerrarEditorSucursal(){
    document.getElementById("sucursales-cliente-vista-editar").hidden = true;
    document.getElementById("sucursales-cliente-vista-lista").hidden = false;
    sucursalEditandoId = null;
    actualizarVisibilidadGuardarCliente();
  }
  document.getElementById("btn-agregar-sucursal-cliente").addEventListener("click", ()=> abrirEditorSucursal(null));
  document.getElementById("btn-cancelar-sucursal-cliente").addEventListener("click", cerrarEditorSucursal);

  document.getElementById("btn-buscar-sucursal-cliente").addEventListener("click", async ()=>{
    const calle = document.getElementById("sucursal-cliente-calle").value.trim();
    const altura = document.getElementById("sucursal-cliente-altura").value.trim();
    const localidad = comboLocalidadSucursal.dataset.valorActual || "";
    const aviso = document.getElementById("sucursal-cliente-aviso-busqueda");
    if(!calle){ aviso.textContent = "Cargá la Calle."; aviso.style.color = "#c0392b"; return; }
    const btn = document.getElementById("btn-buscar-sucursal-cliente");
    btn.disabled = true;
    aviso.textContent = "Buscando…";
    aviso.style.color = "";
    try {
      const direccionLimpia = limpiarDireccionGeocoding(`${calle} ${altura}`.trim());
      const consulta = localidad ? `${direccionLimpia}, ${localidad}` : direccionLimpia;
      const resultado = await geocodificarEnArgentina(consulta, altura);
      if(!resultado){
        aviso.textContent = "No se encontró esa dirección dentro de Buenos Aires — ajustá el pin a mano.";
        aviso.style.color = "#c0392b";
        return;
      }
      aviso.textContent = "Encontrada — ajustá el pin si hace falta y guardá.";
      aviso.style.color = "#1e7e3c";
      mapaSucursalCliente.setView([resultado.lat, resultado.lon], 16);
      marcadorSucursalCliente.setLatLng([resultado.lat, resultado.lon]);
    } catch(e){
      console.error("Error buscando dirección de sucursal:", e);
      aviso.textContent = "Error buscando la dirección.";
      aviso.style.color = "#c0392b";
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("btn-guardar-sucursal-cliente").addEventListener("click", async ()=>{
    const aviso = document.getElementById("sucursal-cliente-aviso-busqueda");
    const nombre = document.getElementById("sucursal-cliente-nombre").value.trim();
    const calle = document.getElementById("sucursal-cliente-calle").value.trim();
    const altura = document.getElementById("sucursal-cliente-altura").value.trim();
    const localidad = comboLocalidadSucursal.dataset.valorActual || "";
    if(!nombre){ aviso.textContent = "Cargá el Nombre de la sucursal."; aviso.style.color = "#c0392b"; return; }
    if(!calle){ aviso.textContent = "Cargá la Calle."; aviso.style.color = "#c0392b"; return; }
    if(!localidad){ aviso.textContent = "Elegí una Localidad."; aviso.style.color = "#c0392b"; return; }
    const { lat, lng } = marcadorSucursalCliente.getLatLng();
    const payload = { nombre, direccion: `${calle} ${altura}`.trim(), localidad, latitud: lat, longitud: lng };
    const btn = document.getElementById("btn-guardar-sucursal-cliente");
    btn.disabled = true;
    try {
      if(sucursalEditandoId){
        const { error } = await sb.from("clientes_sucursales").update(payload).eq("id", sucursalEditandoId);
        if(error){ console.error("Error actualizando clientes_sucursales:", error); await mostrarAviso("No se pudo guardar."); return; }
      } else {
        const { error } = await sb.from("clientes_sucursales").insert({ did_cliente: editarClienteAbriendoDid, ...payload });
        if(error){ console.error("Error insertando clientes_sucursales:", error); await mostrarAviso("No se pudo guardar."); return; }
      }
      await cargarSucursalesCliente(editarClienteAbriendoDid);
      cerrarEditorSucursal();
    } finally {
      btn.disabled = false;
    }
  });

  function renderSucursalesCliente(){
    const tbody = document.getElementById("tabla-sucursales-cliente");
    if(!sucursalesClienteData.length){
      tbody.innerHTML = `<tr><td colspan="4" class="sin-datos">Sin sucursales cargadas.</td></tr>`;
      lucide.createIcons();
      return;
    }
    tbody.innerHTML = sucursalesClienteData.map(s => `
      <tr>
        <td>${s.nombre}</td>
        <td>${s.direccion}${s.latitud == null ? ' <i data-lucide="alert-triangle" style="width:13px; height:13px; color:#c0392b; vertical-align:-2px;" title="Sin ubicar en el mapa"></i>' : ""}</td>
        <td>${s.localidad ? tituloTexto(s.localidad) : "—"}</td>
        <td class="col-opciones">
          <span class="opciones-fila">
            <button type="button" class="btn-icono-chico editar-sucursal" data-id="${s.id}" title="Editar"><i data-lucide="pencil"></i></button>
            <button type="button" class="btn-icono-chico eliminar-sucursal" data-id="${s.id}" title="Eliminar"><i data-lucide="trash-2"></i></button>
          </span>
        </td>
      </tr>
    `).join("");
    lucide.createIcons();
  }
  document.getElementById("tabla-sucursales-cliente").addEventListener("click", async (e)=>{
    const btnEditar = e.target.closest(".editar-sucursal");
    if(btnEditar){
      const s = sucursalesClienteData.find(x => String(x.id) === String(btnEditar.dataset.id));
      if(s) abrirEditorSucursal(s);
      return;
    }
    const btnEliminar = e.target.closest(".eliminar-sucursal");
    if(btnEliminar){
      if(!(await mostrarConfirmacion("¿Eliminar esta sucursal? Las colectas ya planificadas con esta dirección no se borran."))) return;
      const { error } = await sb.from("clientes_sucursales").update({ activo: false }).eq("id", btnEliminar.dataset.id);
      if(error){ console.error("Error eliminando clientes_sucursales:", error); await mostrarAviso("No se pudo eliminar."); return; }
      await cargarSucursalesCliente(editarClienteAbriendoDid);
    }
  });

  // Pedido 2026-12-18: el único "Guardar" del pie del modal aplica a
  // Precios (Sucursales se guarda sola, ver abrirEditorSucursal).
  document.getElementById("modal-editar-cliente-guardar").addEventListener("click", async ()=>{
    const btn = document.getElementById("modal-editar-cliente-guardar");
    btn.disabled = true;
    const textoOriginal = btn.textContent;
    btn.textContent = "Guardando…";
    try {
      await guardarPreciosCliente();
    } finally {
      btn.disabled = false;
      btn.textContent = textoOriginal;
    }
  });
