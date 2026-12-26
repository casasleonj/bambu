/**
 * #1243: nota de un pago cobrado al crear un pedido, leída de su auditoría (`COBRO_FIADO_V2`, origen `CREACION_PEDIDO`).
 * Solo dice lo que la auditoría registró: el pedido creado y, si lo hubo, quién recibió el dinero. Si no se puede leer, nada.
 */
export function notaDeCobroCreacion(datos: string, numeroPorPedido: Map<string, number>): { referencia: string; texto: string } | null {
  let json: unknown
  try { json = JSON.parse(datos) } catch { return null }
  if (!json || typeof json !== 'object') return null
  const d = json as { operacion?: unknown; origen?: unknown; pedidoCreadoId?: unknown; resultado?: { referencia?: unknown; recepcion?: { quien?: unknown; nombre?: unknown } } }
  if (d.operacion !== 'COBRO_FIADO_V2' || d.origen !== 'CREACION_PEDIDO') return null
  const referencia = d.resultado?.referencia
  if (typeof referencia !== 'string' || referencia.length === 0) return null
  const numero = typeof d.pedidoCreadoId === 'string' ? numeroPorPedido.get(d.pedidoCreadoId) : undefined
  let texto = numero != null ? `Cobrado al crear el pedido #${numero}` : 'Cobrado al crear un pedido'
  const r = d.resultado?.recepcion
  if (r?.quien === 'REPARTIDOR' && typeof r.nombre === 'string' && r.nombre.trim()) texto += ` · Recibió: ${r.nombre.trim()} (repartidor)`
  return { referencia, texto }
}
