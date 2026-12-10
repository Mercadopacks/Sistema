// Módulo Colectas (pedido 2026-12-09/10): submenú "Planificación" —
// listado de tiendas activas con sus direcciones/turnos de colecta
// (clientes_colectas). Reusa el modal "Dirección y colecta" que ya
// existía en Configuración > Clientes (js/admin/clientes.js) en vez de
// duplicar el ABM: acá solo se arma la grilla de entrada por tienda.
import { sb } from "../core/supabase.js";
import { cargarAdminClientes, obtenerAdminClientesData, abrirColectasCliente } from "../admin/clientes.js";

let conteoColectasPorDid = {};
let busqueda = "";

export async function cargarColectasPlanificacion(){
  await cargarAdminClientes();
  // Se vuelve a pedir cada vez que se entra a la pantalla (consulta
  // liviana, un solo did_cliente por fila) para no mostrar un conteo
  // viejo después de editar colectas en el modal.
  const { data, error } = await sb.from("clientes_colectas").select("did_cliente").eq("activo", true);
  if(error){ console.error("Error cargando clientes_colectas:", error); return; }
  conteoColectasPorDid = {};
  (data || []).forEach(f => { conteoColectasPorDid[f.did_cliente] = (conteoColectasPorDid[f.did_cliente] || 0) + 1; });
  render();
}

function render(){
  const tbody = document.getElementById("tabla-colectas-planificacion");
  const q = busqueda;
  let filas = obtenerAdminClientesData().filter(c => c.habilitado);
  if(q){
    filas = filas.filter(c =>
      (c.nombre_fantasia || "").toLowerCase().includes(q) ||
      (c.codigo || "").toLowerCase().includes(q)
    );
  }
  if(!filas.length){
    tbody.innerHTML = `<tr><td colspan="4" class="sin-datos">Sin tiendas activas cargadas.</td></tr>`;
    return;
  }
  tbody.innerHTML = filas.map(c => `
    <tr data-did="${c.did}">
      <td>${c.codigo || "—"}</td>
      <td>${c.nombre_fantasia || "—"}</td>
      <td>${conteoColectasPorDid[c.did] || 0}</td>
      <td class="col-opciones">
        <span class="opciones-fila">
          <button type="button" class="btn-icono-chico configurar-colectas-planificacion" data-did="${c.did}" title="Configurar colectas"><i data-lucide="map-pin"></i></button>
        </span>
      </td>
    </tr>
  `).join("");
  lucide.createIcons();
}

document.getElementById("buscar-colectas-planificacion").addEventListener("input", (e)=>{
  busqueda = e.target.value.trim().toLowerCase();
  render();
});

document.getElementById("tabla-colectas-planificacion").addEventListener("click", async (e)=>{
  const btn = e.target.closest(".configurar-colectas-planificacion");
  if(!btn) return;
  await abrirColectasCliente(Number(btn.dataset.did));
});
