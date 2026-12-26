import { randomUUID } from 'crypto'
import type { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { logAudit } from './audit'
import { datosConfirmacionInicial } from './pago-confirmacion'
import { huellaCobroFiado, idResultadoFiado, prepararCobroFiado } from './fiados-cobro-server'
import { acreditarSobranteSaldoFavor, aplicarFondosAPedidos, fondosDesdePagos, type FondoCobro } from './cobro-fifo-aplicar'
import { ORIGEN_EXCEDENTE_PAGO_PEDIDO } from './saldo-favor-origen'
import { cobroCreacionFifoActivo } from './cobro-entrega-fifo-flag'
import { isConsumidorFinalCanonical } from './cliente-canonical'
import type { AplicacionFiado, LineaCobroFiado, ResultadoCobroFiado } from './fiados-cobro'

/**
 * #1243: dinero recibido al CREAR un pedido para un cliente que ya debía otros pedidos. Paga primero los fiados más
 * antiguos (mismo reparto que «Cobrar fiado», #1203 y #1224), después el pedido nuevo hasta su saldo; lo que sobre
 * queda como saldo a favor. El pedido nuevo es siempre el más reciente del cliente: no hay deudas «posteriores».
 *
 * Dos pasos porque el pedido nuevo aún no existe cuando se decide cuánto le llega:
 * 1. `repartirCobroCreacionFifo`, ANTES de guardar el pedido: toma CARTERA del cliente y los PEDIDO de sus deudas
 *    (orden SECUENCIA → CARTERA → PEDIDO, el mismo del cierre de embarque), paga las deudas y devuelve la parte del
 *    pedido nuevo. Devuelve `null` (y no escribe nada) si está apagado, si es la venta sin cliente o si el cliente no
 *    debe nada exigible: el llamador sigue el camino de siempre.
 * 2. `cerrarCobroCreacionFifo`, DESPUÉS de guardar: acredita el sobrante y escribe la auditoría `COBRO_FIADO_V2`
 *    (la que el cierre usa para conciliar el saldo a favor y el historial del cliente para mostrar el reparto).
 *
 * Los pagos se registran como los de creación de hoy: sin `recibidoPorId` ni embarque. La venta en ruta guarda quién
 * vendió en la auditoría (`vendidoPorId`), sin cambiar el cuadre del repartidor.
 */
export interface RepartoCreacionFifo {
  /** Lo que se registra en el pedido nuevo, por medio. Puede quedar vacío. */
  pagosPedido: LineaCobroFiado[]
  /** Deudas anteriores pagadas con este cobro. */
  pagosOtros: AplicacionFiado[]
  culminados: Array<{ pedidoId: string; numero: number }>
  /** Fondos con lo que queda sin aplicar (sobrante). */
  fondos: FondoCobro[]
  pagos: LineaCobroFiado[]
  clienteNombre: string
  metodosPorConfirmar: string[]
  /** #1039: grupo de deuda repartido (negocio del pedido nuevo, o sin negocio). Ausente: por titular. */
  grupo?: { negocioId: string | null; nombre: string | null }
  montoRecibidoCentavos: number
  alPedidoCentavos: number
  /** Fecha (ISO) de cada deuda pagada, para el aviso. */
  fechas: Map<string, string>
}

export async function repartirCobroCreacionFifo(tx: Prisma.TransactionClient, input: {
  clienteId: string
  pagos: LineaCobroFiado[]
  /** Lo que el pedido nuevo puede recibir (centavos): su total menos el saldo a favor ya aplicado. */
  cupoPedidoCentavos: number
  offlineId?: string | null
  usuarioId?: string | null
  /** #1039: negocio del pedido nuevo (null = sin negocio). Solo se pagan fiados de ese mismo grupo. */
  negocioId?: string | null
}): Promise<RepartoCreacionFifo | null> {
  const { clienteId } = input
  const pagos = input.pagos.filter(p => Math.round(p.monto * 100) > 0)
  if (!cobroCreacionFifoActivo() || isConsumidorFinalCanonical(clienteId) || pagos.length === 0) return null
  await acquireAdvisoryLockTx(tx, 'CARTERA', clienteId)
  const candidatos = await tx.pedido.findMany({ where: { clienteId, saldo: { gt: 0 } }, select: { id: true }, orderBy: { id: 'asc' } })
  for (const c of candidatos) await acquireAdvisoryLockTx(tx, 'PEDIDO', c.id)
  const prep = await prepararCobroFiado(clienteId, tx, undefined, { negocioId: input.negocioId ?? null })
  if (!prep || prep.pedidos.length === 0) return null

  const fondos = fondosDesdePagos(pagos)
  const antes = await aplicarFondosAPedidos(tx, { clienteId, pedidos: prep.pedidos, fondos, offlineId: input.offlineId ?? null,
    extrasPago: { recibidoPorId: null, ocurridoAt: null }, metodosPorConfirmar: prep.metodosPorConfirmar, sinEspejo: false,
    usuarioId: input.usuarioId ?? null })

  let cupo = Math.max(0, input.cupoPedidoCentavos)
  const pagosPedido: LineaCobroFiado[] = []
  for (const f of fondos) {
    const centavos = Math.min(cupo, f.restante)
    if (centavos <= 0) continue
    pagosPedido.push({ metodo: f.metodo, monto: centavos / 100 })
    f.restante -= centavos; f.aplicado += centavos; cupo -= centavos
  }
  return { pagosPedido, pagosOtros: antes.pagosAplicados, culminados: antes.culminados, fondos, pagos,
    clienteNombre: prep.clienteNombre, metodosPorConfirmar: prep.metodosPorConfirmar,
    ...(prep.grupo ? { grupo: prep.grupo } : {}),
    montoRecibidoCentavos: pagos.reduce((s, p) => s + Math.round(p.monto * 100), 0),
    alPedidoCentavos: pagosPedido.reduce((s, p) => s + Math.round(p.monto * 100), 0),
    fechas: new Map(prep.pedidos.map(p => [p.id, p.fecha])) }
}

export async function cerrarCobroCreacionFifo(tx: Prisma.TransactionClient, reparto: RepartoCreacionFifo, input: {
  clienteId: string
  pedidoId: string
  pedidoNumero: number
  /** Saldo del pedido nuevo después de este cobro (pesos). */
  saldoPedidoTras: number
  offlineId?: string | null
  usuarioId?: string | null
  vendidoPorId?: string | null
}): Promise<{ saldoFavorAcreditado: number }> {
  const { clienteId, pedidoId } = input
  const auditoriaId = idResultadoFiado(`creacion:${input.offlineId ?? randomUUID()}`)
  // #561: el sobrante de un pago hecho al CREAR un pedido es «Excedente de pago de pedido», no el
  // sobrante de «Cobrar fiado» (mismo mecanismo, un solo origen propio).
  const saldoFavorAcreditado = await acreditarSobranteSaldoFavor(tx, { clienteId, fondos: reparto.fondos,
    offlineId: input.offlineId, auditoriaId, usuarioId: input.usuarioId, esConsumidorFinal: false,
    origen: ORIGEN_EXCEDENTE_PAGO_PEDIDO })
  const sobranteCentavos = reparto.fondos.reduce((s, f) => s + f.restante, 0)
  const pagosAplicados: AplicacionFiado[] = [...reparto.pagosOtros,
    ...(reparto.alPedidoCentavos > 0 ? [{ pedidoId, numero: input.pedidoNumero, montoAplicado: reparto.alPedidoCentavos / 100,
      saldoRestante: input.saldoPedidoTras }] : [])]
  // Venta en ruta: el dinero lo recibió el repartidor; queda dicho en el resultado (el historial del saldo a favor lo
  // muestra), sin tocar los pagos ni el cuadre del repartidor.
  const vendedor = input.vendidoPorId
    ? await tx.trabajador.findUnique({ where: { id: input.vendidoPorId }, select: { nombre: true } })
    : null
  const registradoAt = new Date().toISOString()
  const resultado: ResultadoCobroFiado = { referencia: input.offlineId ?? null, clienteId, clienteNombre: reparto.clienteNombre,
    registradoAt, ...(reparto.grupo ? { grupo: reparto.grupo } : {}), ...(vendedor ? { recepcion: { quien: 'REPARTIDOR' as const, nombre: vendedor.nombre, fecha: registradoAt } } : {}),
    pagosAplicados,
    montoRecibido: reparto.montoRecibidoCentavos / 100, montoAplicado: (reparto.montoRecibidoCentavos - sobranteCentavos) / 100,
    montoSobrante: sobranteCentavos / 100, saldoFavorAcreditado,
    medios: reparto.fondos.map(f => ({ metodo: f.metodo, monto: f.monto, montoAplicado: f.aplicado / 100, saldoFavor: f.restante / 100,
      confirmacion: f.aplicado > 0 ? datosConfirmacionInicial(f.metodo, reparto.metodosPorConfirmar).confirmacion : null })) }
  await logAudit({ id: auditoriaId, entidad: 'Pedido', registroId: clienteId, accion: 'UPDATE', usuarioId: input.usuarioId ?? undefined,
    datos: { operacion: 'COBRO_FIADO_V2', origen: 'CREACION_PEDIDO', pedidoCreadoId: pedidoId,
      ...(input.vendidoPorId ? { vendidoPorId: input.vendidoPorId } : {}),
      huella: huellaCobroFiado({ clienteId, pedidoId, pagos: reparto.pagos, offlineId: input.offlineId ?? null }), resultado,
      monto: reparto.montoRecibidoCentavos / 100, pagos: reparto.pagos, pagosAplicados, saldoFavorAcreditado } }, tx)
  return { saldoFavorAcreditado }
}
