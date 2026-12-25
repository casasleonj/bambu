import { randomUUID } from 'crypto'
import type { Prisma } from '@prisma/client'
import { logAudit } from './audit'
import { datosConfirmacionInicial } from './pago-confirmacion'
import { huellaCobroFiado, idResultadoFiado, prepararCobroEntrega } from './fiados-cobro-server'
import { acreditarSobranteSaldoFavor, aplicarFondosAPedidos, fondosDesdePagos, type ExtrasPago } from './cobro-fifo-aplicar'
import type { AplicacionFiado, LineaCobroFiado, ResultadoCobroFiado } from './fiados-cobro'

/**
 * #1203: cobro registrado por la oficina al entregar un pedido. El dinero paga primero las deudas más antiguas del
 * cliente, luego el pedido que se entrega (hasta su saldo), luego las deudas más nuevas; lo que sobra queda como saldo
 * a favor. Las deudas se escriben con el mismo reparto que «Cobrar fiado» (`aplicarFondosAPedidos`); la parte del
 * pedido que se entrega la escribe el caso de uso con su camino de siempre (Pago, factura, proyecciones).
 *
 * Precondición: el llamador ya tiene CARTERA del cliente y PEDIDO del pedido que se entrega (en ese orden, el mismo
 * de «Cobrar fiado»), incluidos los candidatos al reparto antes de CARGA.
 * Si apareció una deuda nueva, se aborta para recalcular, sin adquirir candados en orden inverso.
 *
 * Devuelve `null` si el cliente no tiene otras deudas (o la función está apagada): entonces nada se escribe y el
 * cobro sigue el camino anterior sin ningún cambio.
 */
export interface CobroEntregaFifoInput {
  clienteId: string
  pedidoId: string
  pedidoNumero: number
  /** Saldo del pedido que se entrega, ya con la entrega aplicada (centavos). */
  saldoPedidoCentavos: number
  pagos: LineaCobroFiado[]
  offlineId?: string | null
  extrasPago: ExtrasPago
  /**
   * #1224: quién registra el cobro. La ruta y el cierre del embarque guardan el embarque y el repartidor en cada abono
   * y en el sobrante (el dinero lo recibió el repartidor en esa misión).
   */
  origen?: 'ENTREGA_OFICINA' | 'ENTREGA_RUTA' | 'CIERRE_EMBARQUE'
  usuarioId?: string
  pedidosBloqueados: ReadonlySet<string>
}

export interface CobroEntregaFifoResultado {
  /** Lo que se registra en el pedido que se entrega, por medio. Puede quedar vacío. */
  pagosPedido: LineaCobroFiado[]
  /** Deudas pagadas con este cobro (sin el pedido que se entrega). */
  pagosOtros: AplicacionFiado[]
  culminados: Array<{ pedidoId: string; numero: number }>
  saldoFavorAcreditado: number
  /** Total recibido (centavos), para la regla de entrega del repartidor (#1224). */
  montoRecibidoCentavos: number
}

/** Candidatos bajo CARTERA, antes de tomar todos los PEDIDO en orden estable. */
export async function listarPedidosCobro(tx: Prisma.TransactionClient, clienteIds: string[]): Promise<string[]> {
  if (!clienteIds.length) return []
  const candidatos = await tx.pedido.findMany({ where: { clienteId: { in: clienteIds }, saldo: { gt: 0 } }, select: { id: true } })
  return candidatos.map(p => p.id)
}

export async function aplicarCobroEntregaFifo(tx: Prisma.TransactionClient, input: CobroEntregaFifoInput): Promise<CobroEntregaFifoResultado | null> {
  const { clienteId, pedidoId } = input
  const prep = await prepararCobroEntrega(clienteId, pedidoId, tx)
  if (!prep?.activo || (!prep.anteriores.length && !prep.posteriores.length)) return null
  if ([...prep.anteriores, ...prep.posteriores].some(p => !input.pedidosBloqueados.has(p.id)))
    throw new Error('COBRO_CAMBIO_CONCURRENTE: Cambió la cartera del cliente. Actualiza el reparto antes de registrar.')

  const fondos = fondosDesdePagos(input.pagos)
  const comunes = { clienteId, fondos, offlineId: input.offlineId ?? null, extrasPago: input.extrasPago,
    metodosPorConfirmar: prep.metodosPorConfirmar, sinEspejo: false, usuarioId: input.usuarioId }

  const antes = await aplicarFondosAPedidos(tx, { ...comunes, pedidos: prep.anteriores })
  let cupo = Math.max(0, input.saldoPedidoCentavos)
  const pagosPedido: LineaCobroFiado[] = []
  for (const f of fondos) {
    const centavos = Math.min(cupo, f.restante)
    if (centavos <= 0) continue
    pagosPedido.push({ metodo: f.metodo, monto: centavos / 100 })
    f.restante -= centavos; f.aplicado += centavos; cupo -= centavos
  }
  const alPedidoCentavos = pagosPedido.reduce((s, p) => s + Math.round(p.monto * 100), 0)
  const despues = await aplicarFondosAPedidos(tx, { ...comunes, pedidos: prep.posteriores })

  // Misma auditoría que «Cobrar fiado» (COBRO_FIADO_V2): el cierre la usa para conciliar el saldo a favor con su
  // ingreso, y el historial del cliente muestra el reparto. Espacio de ids propio para no chocar con Fiados.
  const auditoriaId = idResultadoFiado(`entrega:${input.offlineId ?? randomUUID()}`)
  const origen = input.origen ?? 'ENTREGA_OFICINA'
  const embarqueId = input.extrasPago.embarqueId ?? null
  const capturaEnMision = origen !== 'ENTREGA_OFICINA'
  const saldoFavorAcreditado = await acreditarSobranteSaldoFavor(tx, { clienteId, fondos, offlineId: input.offlineId,
    auditoriaId, usuarioId: input.usuarioId, esConsumidorFinal: false,
    ...(capturaEnMision ? { captura: { embarqueId, recibidoPorId: input.extrasPago.recibidoPorId } } : {}) })
  const montoRecibidoCentavos = input.pagos.reduce((s, p) => s + Math.round(p.monto * 100), 0)
  const sobranteCentavos = fondos.reduce((s, f) => s + f.restante, 0)
  const saldoPedidoTras = (Math.max(0, input.saldoPedidoCentavos) - alPedidoCentavos) / 100
  const pagosAplicados: AplicacionFiado[] = [...antes.pagosAplicados,
    ...(alPedidoCentavos > 0 ? [{ pedidoId, numero: input.pedidoNumero, montoAplicado: alPedidoCentavos / 100, saldoRestante: saldoPedidoTras }] : []),
    ...despues.pagosAplicados]
  const resultado: ResultadoCobroFiado = { referencia: input.offlineId ?? null, clienteId, clienteNombre: prep.clienteNombre,
    registradoAt: new Date().toISOString(), pagosAplicados,
    montoRecibido: montoRecibidoCentavos / 100, montoAplicado: (montoRecibidoCentavos - sobranteCentavos) / 100,
    montoSobrante: sobranteCentavos / 100, saldoFavorAcreditado,
    medios: fondos.map(f => ({ metodo: f.metodo, monto: f.monto, montoAplicado: f.aplicado / 100, saldoFavor: f.restante / 100,
      confirmacion: f.aplicado > 0 ? datosConfirmacionInicial(f.metodo, prep.metodosPorConfirmar).confirmacion : null })) }
  await logAudit({ id: auditoriaId, entidad: 'Pedido', registroId: clienteId, accion: 'UPDATE', usuarioId: input.usuarioId,
    datos: { operacion: 'COBRO_FIADO_V2', origen, pedidoEntregadoId: pedidoId,
      ...(capturaEnMision ? { embarqueId, recibidoPorId: input.extrasPago.recibidoPorId } : {}),
      huella: huellaCobroFiado({ clienteId, pedidoId, pagos: input.pagos, offlineId: input.offlineId ?? null }), resultado,
      monto: montoRecibidoCentavos / 100, pagos: input.pagos, pagosAplicados, saldoFavorAcreditado } }, tx)

  return { pagosPedido, pagosOtros: [...antes.pagosAplicados, ...despues.pagosAplicados],
    culminados: [...antes.culminados, ...despues.culminados], saldoFavorAcreditado, montoRecibidoCentavos }
}
