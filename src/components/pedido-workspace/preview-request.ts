import type { DraftPedido } from './types'

/**
 * #353: la recogida solo vale para un pedido a domicilio que lleva botellón. Si la oficina cambia a punto o
 * quita el botellón, la marca deja de enviarse (el servidor la rechazaría).
 */
export function recogerBotellonEfectivo(draft: DraftPedido): boolean {
  return draft.recogerBotellon === true && draft.canal === 'DOMICILIO' &&
    draft.items.some((i) => i.producto === 'BOTELLON' && i.cantidad > 0)
}

/** ¿el draft tiene lo mínimo para pedir un preview? */
export function isPreviewable(draft: DraftPedido): boolean {
  return (!!draft.clienteId || !!draft.clienteNuevo) && draft.items.some((i) => i.cantidad > 0)
}

function toRequestBody(draft: DraftPedido, pedidoId?: string, borradorId?: string) {
  return {
    clienteId: draft.clienteId ?? undefined,
    clienteNuevo: draft.clienteId ? undefined : draft.clienteNuevo,
    negocioId: draft.negocioId ?? undefined,
    canal: draft.canal,
    origen: draft.origen,
    items: draft.items
      .filter((i) => i.cantidad > 0 || (i.cantidadRegalo ?? 0) > 0)
      .map((i) => ({ producto: i.producto, cantidad: i.cantidad, precioManual: i.precioManual, cantidadRegalo: i.cantidadRegalo })),
    // modo edición: el PUT es declarativo de items, los pagos no se re-envían.
    pagos: pedidoId ? undefined : (draft.pagos.length > 0 ? draft.pagos : undefined),
    entregado: draft.entregado,
    // snapshot de dirección del pedido → suficiencia de entrega (autoridad única).
    direccionEntrega: draft.canal === 'DOMICILIO' ? (draft.direccionEntrega || undefined) : undefined,
    barrioEntrega: draft.canal === 'DOMICILIO' ? (draft.barrioEntrega || undefined) : undefined,
    entregaLat: draft.canal === 'DOMICILIO' ? (draft.entregaLat ?? undefined) : undefined,
    entregaLng: draft.canal === 'DOMICILIO' ? (draft.entregaLng ?? undefined) : undefined,
    pedidoOrigenId: draft.pedidoOrigenId,
    ventaEnRuta: draft.ventaEnRuta ? true : undefined,
    excepcionId: draft.excepcionId,
    // #353: al editar se envía siempre (true/false) para poder quitar la marca; al crear, solo si aplica.
    recogerBotellon: pedidoId ? recogerBotellonEfectivo(draft) : (recogerBotellonEfectivo(draft) || undefined),
    pedidoId,
    // #408: el reintento del MISMO borrador no es una venta repetida (solo al crear).
    borradorId: pedidoId ? undefined : borradorId,
  }
}

export function previewRequestKey(draft: DraftPedido, pedidoId?: string, borradorId?: string): string {
  return JSON.stringify(toRequestBody(draft, pedidoId, borradorId))
}

/** Identidad editable del destino (NO incluye cantidades, precios ni pagos). */
export function entregaDraftKey(draft: DraftPedido): string {
  const { clienteId, clienteNuevo, negocioId, canal, direccionEntrega, barrioEntrega, entregaLat, entregaLng, origen, ventaEnRuta, entregado } = toRequestBody(draft)
  return JSON.stringify([clienteId, clienteNuevo, negocioId, canal, direccionEntrega, barrioEntrega, entregaLat, entregaLng, origen, ventaEnRuta, entregado])
}

/** Un link propio que se está leyendo pertenece a una selección concreta. */
export function compradorDestinoKey(draft: DraftPedido): string {
  const { clienteId, clienteNuevo, negocioId, canal } = toRequestBody(draft)
  return JSON.stringify([clienteId, clienteNuevo, negocioId, canal])
}
