import { CLAVE_SIN_BARRIO, CLAVE_VENTA_ANONIMA, ETIQUETA_SIN_BARRIO, construirCatalogoBarrios, esVentaAnonima, resolverGrupoBarrio, type CatalogoBarrios, type FuenteBarrioCanonico, type FuenteGrupoBarrio, type GrupoBarrio } from './grupo-barrio'
import { ordenarBarriosFIFO } from './fifo-barrio'
import { claveGestionBarrio, nivelGestionBarrio } from './prioridad-gestion-barrio'
import { cantidadFisicaProductoPedido, pedidoParaCargaPendiente, type PedidoCapacidadInput } from '@/lib/embarque-capacidad'
import { PRODUCT_CODES } from '@/modules/embarques/domain/value-objects/Carga'

/** Proyección común para lista de detalle y tarjetas del cierre. Las filas
 * conservan su identidad; agrupar nunca modifica ni elimina pedidos. */
export function agruparPedidosVisuales<T>(pedidos: readonly T[], grupoDe: (p: T) => GrupoBarrio) {
  const grupos = new Map<string, { clave: string; nombre: string; pedidos: T[] }>()
  for (const pedido of pedidos) {
    const { clave, etiqueta } = grupoDe(pedido)
    const grupo = grupos.get(clave) ?? { clave, nombre: etiqueta, pedidos: [] }
    grupo.pedidos.push(pedido)
    grupos.set(clave, grupo)
  }
  return [...grupos.values()]
}

/** El mismo identificador de barrio que Pedidos: catálogo/alias, destino
 * puntual > negocio > titular. Una venta anónima en ruta no es del barrio
 * ficticio del Consumidor Final ni una venta en el punto de fábrica. */
export function resolverGrupoBarrioEmbarque(p: FuenteGrupoBarrio & { clienteId?: string | null; origen?: string | null }, catalogo: CatalogoBarrios): GrupoBarrio {
  if (esVentaAnonima(p) && !p.overrideBarrio?.trim() && !p.overrideDireccion?.trim()) {
    return { clave: CLAVE_VENTA_ANONIMA, etiqueta: 'Ventas libres sin cliente' }
  }
  return resolverGrupoBarrio(p, catalogo)
}

/** El barrio canónico puede ser la única evidencia territorial de esa
 * fuente. Mantener el destino textual consistente con el grupo elegido. */
export function fuenteTextoBarrioCanonico<T extends FuenteBarrioCanonico>(fuente: T): T & { barrio: string } {
  return { ...fuente, barrio: fuente.barrio?.trim() || fuente.barrioCanonico?.nombre || '' }
}

const catalogoVacio = construirCatalogoBarrios([])
function grupoEfectivo(p: { grupoBarrio?: GrupoBarrio; barrioTexto?: string; direccionTexto?: string }): GrupoBarrio {
  // Solo texto efectivo ya resuelto si se trata de un DTO histórico que aún
  // no trae identidad canónica. No adivinar el barrio del titular.
  return p.grupoBarrio ?? resolverGrupoBarrio({ overrideBarrio: p.barrioTexto, overrideDireccion: p.direccionTexto }, catalogoVacio)
}

interface PedidoDetalleBarrio extends PedidoCapacidadInput {
  id: string
  numero: number
  estadoEntrega: string
  saldo: number
  origen?: string | null
  createdAt?: string | Date | null
  fechaEntrega?: string | Date | null
  entregaNoAntesDe?: string | null
  grupoBarrio?: GrupoBarrio
  barrioTexto?: string
  direccionTexto?: string
}

function fechaValida(valor?: string | Date | null): Date | null {
  if (!valor) return null
  const fecha = new Date(valor)
  return Number.isFinite(fecha.getTime()) ? fecha : null
}

function itemsGestion(p: PedidoCapacidadInput) {
  if (p.items?.length) return p.items.map(i => ({
    cantPedido: i.cantPedido, cantEntrega: i.cantEntrega ?? 0,
    cantRegaloPedido: i.cantRegaloPedido ?? 0, cantRegaloEntrega: i.cantRegaloEntrega ?? 0,
  }))
  // Pedidos históricos: el mismo fallback físico de los embarques. No
  // perder el pendiente de un pedido anterior a PedidoItem.
  const pendiente = pedidoParaCargaPendiente(p)
  return PRODUCT_CODES.map(codigo => {
    const total = cantidadFisicaProductoPedido(p, codigo)
    const falta = cantidadFisicaProductoPedido(pendiente, codigo)
    return { cantPedido: total, cantEntrega: Math.max(0, total - falta), cantRegaloPedido: 0, cantRegaloEntrega: 0 }
  })
}

/** #859/#1238: los barrios van por FIFO de demanda física exigible. Dentro
 * del barrio se conserva exactamente la prioridad operativa de Pedidos:
 * ya toca / habitual exigible / resto, luego antigüedad y folio; lo futuro,
 * cobro pendiente y completado no desplazan una entrega exigible. */
export function agruparPedidosDetalleEmbarque<T extends PedidoDetalleBarrio>(pedidos: readonly T[], ahora: Date) {
  const datos = new Map(pedidos.map(p => {
    const grupo = grupoEfectivo(p)
    const gestion = { estadoEntrega: p.estadoEntrega, fechaEntrega: fechaValida(p.fechaEntrega),
      entregaNoAntesDe: p.entregaNoAntesDe, saldo: p.saldo, origen: p.origen, items: itemsGestion(p) }
    return [p.id, { grupo, gestion, fecha: fechaValida(p.createdAt), prioridad: claveGestionBarrio(gestion, ahora) }] as const
  }))
  const exigibles = pedidos.flatMap(p => {
    const d = datos.get(p.id)!
    // Sin fecha original fiable no se inventa una posición FIFO.
    return d.fecha && d.grupo.clave !== CLAVE_VENTA_ANONIMA && nivelGestionBarrio(d.gestion, ahora) === 0
      ? [{ id: p.id, barrioClave: d.grupo.clave, createdAt: d.fecha }] : []
  })
  const posiciones = new Map(ordenarBarriosFIFO(exigibles).map((g, i) => [g.clave, i]))
  const cola = (clave: string) => clave === CLAVE_VENTA_ANONIMA ? 2 : clave === CLAVE_SIN_BARRIO ? 1 : 0
  const grupos = agruparPedidosVisuales(pedidos, p => datos.get(p.id)?.grupo ?? { clave: CLAVE_SIN_BARRIO, etiqueta: ETIQUETA_SIN_BARRIO })
  grupos.sort((a, b) =>
    (posiciones.get(a.clave) ?? Number.MAX_SAFE_INTEGER) - (posiciones.get(b.clave) ?? Number.MAX_SAFE_INTEGER) ||
    cola(a.clave) - cola(b.clave) || a.nombre.localeCompare(b.nombre) || a.clave.localeCompare(b.clave))
  for (const g of grupos) g.pedidos.sort((a, b) => {
    const da = datos.get(a.id)!, db = datos.get(b.id)!
    return da.prioridad.nivel - db.prioridad.nivel || da.prioridad.prioridad - db.prioridad.prioridad ||
      (da.fecha?.getTime() ?? Number.MAX_SAFE_INTEGER) - (db.fecha?.getTime() ?? Number.MAX_SAFE_INTEGER) ||
      a.numero - b.numero || a.id.localeCompare(b.id)
  })
  return grupos
}
