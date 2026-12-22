/**
 * Botellones — movimientos físicos separados (FASE 8, ADR-BOTELLONES-001).
 *
 * Contrato §16: un botellón recogido sin entrega sigue siendo un estado válido
 * y consultable. Se conserva la diferencia `recogido ≠ entregado`, y NO se
 * transforma automáticamente una recogida en una entrega.
 *
 * #353: el botellón es del cliente y viaja con su pedido. La recogida (vacío) es un `RETORNO`
 * repartidor→almacén atribuido al pedido de botellón y a su cliente; la devolución (lleno) es la entrega de
 * ese mismo pedido. No hay entrega suelta de botellones: contaba dos veces el mismo hecho físico.
 */

import type { MovimientoFisicoInput } from './ledger-fisico.service'

export const TIPO_ENVASE_RECOGIDO = 'RECOGIDO'

export function construirMovimientoRecogidaBotellon(input: {
  cantidad: number
  pedidoId: string
  clienteId: string
}): MovimientoFisicoInput {
  return {
    tipo: 'RETORNO',
    producto: 'BOTELLON',
    cantidad: input.cantidad,
    origen: 'VEHICULO',
    destino: 'ALMACEN',
    metadata: { tipoEnvase: TIPO_ENVASE_RECOGIDO, pedidoId: input.pedidoId, clienteId: input.clienteId },
  }
}

/** Botellones que pide un pedido: líneas BOTELLON (pedido + regalo) o, en pedidos antiguos, los campos legacy. */
export function botellonesDelPedido(p: {
  items: Array<{ producto: string; cantPedido: number; cantRegaloPedido?: number | null }>
  cBotellonFabPed?: number | null
  cBotellonDomPed?: number | null
}): number {
  const lineas = p.items.filter((i) => i.producto === 'BOTELLON')
  if (lineas.length > 0) return lineas.reduce((s, i) => s + i.cantPedido + (i.cantRegaloPedido ?? 0), 0)
  return (p.cBotellonFabPed ?? 0) + (p.cBotellonDomPed ?? 0)
}
