/**
 * ¿Una edición pide cambiar líneas o solo reenvía lo mismo?
 *
 * Regla ÚNICA, compartida por el cliente (para decidir si envía `items`) y por
 * el servidor (para decidir si aplican las guardas de cantidades/N2 y si se
 * re-precifica). Si divergieran, el formulario podría enviar `items` que el
 * servidor trate como cambio (o al revés).
 *
 * Una línea solicitada NO cambia nada si pide la misma cantidad y (o no trae
 * precio manual, o repite el precio manual ya vigente de esa línea).
 */

import { PRODUCTO_CON_RECOGIDA } from '@/modules/pedidos/domain/services/pricing-algorithm.service'

export interface LineaPrevia {
  producto: string
  cantidad: number
  cantidadRegalo?: number
  precio: number
  precioOrigen: string
}

export interface LineaSolicitadaPlana {
  producto: string
  cantidad: number
  cantidadRegalo?: number
  precioManual?: number
}

export function lineaSinCambio(
  previo: Pick<LineaPrevia, 'cantidad' | 'precio' | 'precioOrigen'> | undefined,
  solicitada: Pick<LineaSolicitadaPlana, 'cantidad' | 'precioManual'>,
): boolean {
  if (!previo || previo.cantidad !== solicitada.cantidad) return false
  if (!solicitada.precioManual) return true
  return previo.precioOrigen === 'manual' && previo.precio === solicitada.precioManual
}

/** true si `solicitadas` (ignorando cantidad 0) difiere de `previas` en alguna línea. */
export function itemsCambiaron(previas: LineaPrevia[], solicitadas: LineaSolicitadaPlana[]): boolean {
  const activas = solicitadas.filter((l) => l.cantidad > 0 || (l.cantidadRegalo ?? 0) > 0)
  if (activas.length !== previas.length) return true
  const porProducto = new Map(previas.map((p) => [p.producto, p]))
  return activas.some((l) => !lineaSinCambio(porProducto.get(l.producto), l) ||
    (l.cantidadRegalo !== undefined && l.cantidadRegalo !== (porProducto.get(l.producto)?.cantidadRegalo ?? 0)))
}

/** Precio y origen que una línea ya tiene guardados en el pedido. */
export interface LineaGuardada {
  producto: string
  cantidad: number
  precio: number
  precioOrigen: string
}

/**
 * #1252 · ¿Con qué precio cobra el guardado esta línea de una edición?
 *
 * Misma regla que `ActualizarPedidoUseCase`: una línea sin cambio (`lineaSinCambio`) conserva
 * el precio y el origen guardados; cualquier otra se cobra con el precio de hoy. Devuelve el
 * precio guardado, o `null` cuando la línea debe usar el precio de hoy (nueva, otra cantidad u
 * otro precio a mano). La pantalla y la vista previa la usan para mostrar lo que se guardará.
 */
export function precioGuardadoVigente(
  guardada: LineaGuardada | undefined,
  solicitada: Pick<LineaSolicitadaPlana, 'cantidad' | 'precioManual'>,
  opciones: { recogidaCambia?: boolean } = {},
): { precio: number; precioOrigen: string } | null {
  if (!guardada || !Number.isFinite(guardada.precio)) return null
  if (!lineaSinCambio(guardada, solicitada)) return null
  // #353: marcar o quitar la recogida cambia el precio del botellón aunque la línea no cambie
  // (ActualizarPedidoUseCase lo recalcula), salvo un precio a mano o el especial del cliente.
  if (opciones.recogidaCambia && guardada.producto === PRODUCTO_CON_RECOGIDA &&
    guardada.precioOrigen !== 'manual' && guardada.precioOrigen !== 'cliente') return null
  return { precio: guardada.precio, precioOrigen: guardada.precioOrigen }
}

/** Índice por producto de las líneas guardadas (la última gana si se repitiera, como en el servidor). */
export function guardadasPorProducto(guardadas: ReadonlyArray<LineaGuardada> | undefined): Map<string, LineaGuardada> {
  return new Map((guardadas ?? []).map((g) => [g.producto, g]))
}
