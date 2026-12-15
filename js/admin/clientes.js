// Configuración > Clientes: listado de clientes de Lightdata (solo lectura),
// detalle con cuentas asociadas, y Precios por cliente (precios_cliente /
// _envio / _flete). La gestión de Dirección y días de colecta
// (clientes_colectas) se sacó de acá el 2026-12-15 — ahora vive entera en
// Colectas · Planificación (js/pantallas/colectas-planificacion.js).
// Viene de index.html (Etapa 5a de migración a ES Modules, 2026-11-25).
// Usa el global "lucide" cargado por CDN en index.html.
import { sb } from "../core/supabase.js";
import { formatearMoneda, parsearMoneda } from "../core/formato.js";
import { mostrarAviso } from "../ui/dialogos.js";
import { crearComboGenerico, crearPopoverGenerico } from "../ui/combos.js";
import { abmCordones, abmTamanosPaquete } from "./abm-simple.js";
import { nombreCliente } from "../core/catalogos.js";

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
            <button type="button" class="btn-icono-chico ver" data-id="${c.did}" title="Ver detalle"><i data-lucide="eye"></i></button>
            <button type="button" class="btn-icono-chico configurar-precios" data-did="${c.did}" title="Configurar precios"><i data-lucide="dollar-sign"></i></button>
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

  async function abrirDetalleCliente(did){
    const c = adminClientesData.find(x => String(x.did) === String(did));
    if(!c) return;
    document.getElementById("modal-detalle-cliente-titulo").textContent = `Cliente — ${c.nombre_fantasia || c.did}`;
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
      <h3 style="margin-bottom:0;">Cuentas asociadas</h3>
      <div class="tabla-scroll tabla-cuentas-cliente-scroll"><p class="sin-datos">Cargando…</p></div>
    `;
    lucide.createIcons();
    document.getElementById("modal-detalle-cliente").hidden = false;

    // Las cuentas completas (7 columnas de IDs externos) se piden recién
    // acá, para ESTE cliente puntual — no en cargarAdminClientes() para
    // los 296 clientes de la lista (ver Regla de consultas en
    // reglas_de_negocio.md, 2026-11-21).
    const { data: cuentas, error } = await sb.from("lightdata_cuentas").select("*").eq("did_cliente", did);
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
  document.getElementById("modal-detalle-cliente-cerrar").addEventListener("click", ()=>{
    document.getElementById("modal-detalle-cliente").hidden = true;
  });
  document.getElementById("modal-detalle-cliente").addEventListener("click", (e)=>{
    if(e.target.id === "modal-detalle-cliente") document.getElementById("modal-detalle-cliente").hidden = true;
  });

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

  document.getElementById("tabla-admin-clientes").addEventListener("click", (e)=>{
    const btnPrecios = e.target.closest(".configurar-precios");
    if(btnPrecios) abrirPreciosCliente(Number(btnPrecios.dataset.did));
  });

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

    document.getElementById("modal-precios-cliente-titulo").textContent = `Precios — ${nombreCliente(cliente)}`;
    const tipoServicio = cab ? cab.tipo_servicio : "ultima_milla";
    const comboTipo = document.getElementById("combo-precios-cliente-tipo-servicio");
    comboTipo.dataset.valorActual = tipoServicio;
    comboTipo.querySelector(".combo-filtro-btn").textContent = labelTipoServicioPrecio(tipoServicio) === "Fulfillment" ? "Fulfillment (última milla + almacenamiento)" : "Última milla";
    comboTipo.querySelectorAll("li").forEach(li => li.setAttribute("aria-selected", String(li.dataset.valor === tipoServicio)));
    actualizarVisibilidadFulfillment();

    document.getElementById("modal-precios-cliente-deposito").value = formatearMoneda(cab ? cab.precio_deposito_pallet : null);
    document.getElementById("modal-precios-cliente-despacho").value = formatearMoneda(cab ? cab.precio_despacho_envio : null);
    document.getElementById("modal-precios-cliente-turbo").value = formatearMoneda(cab ? cab.precio_turbo_envio : null);
    document.getElementById("modal-precios-cliente-colecta").value = formatearMoneda(cab ? cab.precio_colecta : null);

    if(!cordones.length || !tamanos.length || categoriasCliente.some(cat => !cat.ids.length)){
      document.getElementById("precios-cliente-matriz-envios").innerHTML = `<p class="sin-datos">Cargá los Tamaños de paquete (Pequeño, Mediano y Grande) y al menos un Cordón en Configuración antes de armar el tarifario.</p>`;
      document.getElementById("precios-cliente-matriz-flete").innerHTML = "";
    } else {
      document.getElementById("precios-cliente-matriz-envios").innerHTML = `
        <table>
          <thead><tr><th>Tamaño \\ Cordón</th>${cordones.map(c => `<th>${c.texto}</th>`).join("")}</tr></thead>
          <tbody>
            ${categoriasCliente.map(cat => `
              <tr>
                <td>${cat.texto}</td>
                ${cordones.map(c => `<td><input type="text" inputmode="decimal" class="cel-input input-moneda precio-envio-input" data-tamanos="${cat.ids.join(",")}" data-cordon="${c.valor}" value="${precioEnvioCategoria(cat, c.valor)}" /></td>`).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      `;
      document.getElementById("precios-cliente-matriz-flete").innerHTML = `
        <table>
          <thead><tr>${cordones.map(c => `<th>${c.texto}</th>`).join("")}</tr></thead>
          <tbody>
            <tr>${cordones.map(c => `<td><input type="text" inputmode="decimal" class="cel-input input-moneda precio-flete-input" data-cordon="${c.valor}" value="${precioFlete(c.valor)}" /></td>`).join("")}</tr>
          </tbody>
        </table>
      `;
    }
    document.getElementById("modal-precios-cliente").hidden = false;
  }

  // Reformatea a "$ 0.000,00" al salir del campo (delegado en el modal
  // porque los inputs de la matriz se arman dinámicamente en cada
  // apertura — ver Regla 7 de sección 1). Mientras se está escribiendo
  // se deja el valor tal cual lo tipea la persona, reformatear en cada
  // tecla saltaría el cursor al final todo el tiempo.
  document.getElementById("modal-precios-cliente").addEventListener("focusout", (e)=>{
    if(e.target.classList && e.target.classList.contains("input-moneda")){
      e.target.value = formatearMoneda(parsearMoneda(e.target.value));
    }
  });

  document.getElementById("modal-precios-cliente-cerrar").addEventListener("click", ()=>{
    document.getElementById("modal-precios-cliente").hidden = true;
  });
  document.getElementById("modal-precios-cliente").addEventListener("click", (e)=>{
    if(e.target.id === "modal-precios-cliente") document.getElementById("modal-precios-cliente").hidden = true;
  });
  document.getElementById("modal-precios-cliente-guardar").addEventListener("click", async ()=>{
    const did = preciosClienteAbriendoDid;
    if(!did) return;
    const btn = document.getElementById("modal-precios-cliente-guardar");
    const textoOriginal = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Guardando…";
    try {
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
      document.getElementById("modal-precios-cliente").hidden = true;
    } finally {
      btn.disabled = false;
      btn.textContent = textoOriginal;
    }
  });
  document.getElementById("tabla-admin-clientes").addEventListener("click", (e)=>{
    const btn = e.target.closest(".btn-icono-chico.ver");
    if(btn) abrirDetalleCliente(btn.dataset.id);
  });
