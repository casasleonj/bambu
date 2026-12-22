import type { Prisma } from '@prisma/client'
import { logAudit } from './audit'
import { calcularEstadoPago, shouldFireCulminado } from './pedido-utils'
import { getNextNumero } from './sequence'
import { registrarReceivableEntry } from './receivable-entry'
import { datosConfirmacionInicial } from './pago-confirmacion'
import { idConsumoBonoAbono, idConsumoBonoPago, OPERACION_CONSUMO_BONO } from './bono-saldo-favor'
import { fijarUsuarioDeCambio } from './usuario-transaccion'
import type { AplicacionFiado, DeudaFiado, LineaCobroFiado } from './fiados-cobro'

/**
 * #1203: reparto por antigüedad compartido entre «Cobrar fiado» (Fiados) y la entrega
 * registrada por la oficina. Antes vivía solo en `pagar-fiado/route.ts`; se extrajo SIN
 * cambiar sus escrituras (mismo orden, mismas tablas) para que ambos caminos apliquen el
 * dinero igual. El llamador ya tiene CARTERA del cliente y los PEDIDO de las deudas.
 */
export interface FondoCobro extends LineaCobroFiado {
  /** Centavos que aún no se aplican. */
  restante: number
  /** Centavos ya aplicados a pedidos. */
  aplicado: number
}

export const fondosDesdePagos = (pagos: LineaCobroFiado[]): FondoCobro[] =>
  pagos.map(p => ({ ...p, restante: Math.round(p.monto * 100), aplicado: 0 }))

/** Quién recibió el dinero, cuándo ocurrió y (#1224) en qué embarque se capturó. */
export interface ExtrasPago { recibidoPorId: string | null; ocurridoAt: Date | null; embarqueId?: string | null }

export interface AplicarFondosInput {
  clienteId: string
  /** Deudas en el orden del reparto (fecha, número), como las da `prepararCobroFiado`. */
  pedidos: DeudaFiado[]
  /** Se modifican en sitio: `restante` baja y `aplicado` sube. */
  fondos: FondoCobro[]
  offlineId?: string | null
  /** La gestión de oficina (#472) y el cobro en ruta (#1224) los escriben en el Pago. */
  extrasPago?: ExtrasPago
  metodosPorConfirmar: string[]
  /** #796: el cobro de UN pedido del día no crea el Abono espejo. */
  sinEspejo: boolean
  usuarioId?: string | null
}

export interface AplicarFondosResultado {
  pagosAplicados: AplicacionFiado[]
  culminados: Array<{ pedidoId: string; numero: number }>
}

export async function aplicarFondosAPedidos(tx: Prisma.TransactionClient, input: AplicarFondosInput): Promise<AplicarFondosResultado> {
  const { clienteId, fondos, offlineId, extrasPago, metodosPorConfirmar, sinEspejo, usuarioId } = input
  // #1222 fase 2: la base pone «quién registró» de cada Pago/Abono con este usuario (no se puede falsear).
  await fijarUsuarioDeCambio(tx, usuarioId)
  const pagosAplicados: AplicacionFiado[] = []
  const culminados: Array<{ pedidoId: string; numero: number }> = []
  for (const pedido of input.pedidos) {
    if (fondos.every(f => f.restante <= 0)) break
    let saldo = Math.round(pedido.saldo * 100)
    let pagado = Math.round(pedido.totalPagado * 100)
    let exigible = Math.round((pedido.exigible ?? pedido.saldo) * 100)
    let aplicado = 0
    for (const fondo of fondos) {
      const centavos = Math.min(saldo, exigible, fondo.restante)
      if (centavos <= 0) continue
      const montoAplicar = centavos / 100
      const pago = await tx.pago.create({ data: { pedidoId: pedido.id, metodo: fondo.metodo,
        monto: montoAplicar, offlineId: offlineId ?? null, ...(extrasPago ?? {}),
        ...datosConfirmacionInicial(fondo.metodo, metodosPorConfirmar) } })
      // Cuando no se genera Abono, el Pago prueba el débito del BONO.
      // Auditoría y descuento pertenecen a la misma transacción.
      if (fondo.metodo === 'BONO' && (sinEspejo || !pedido.factura)) {
        await logAudit({
          id: idConsumoBonoPago(pago.id),
          entidad: 'Pago', registroId: pago.id, accion: 'CREATE',
          usuarioId,
          datos: { operacion: OPERACION_CONSUMO_BONO, clienteId, metodo: 'BONO', monto: montoAplicar },
        }, tx)
      }
      saldo -= centavos; exigible -= centavos; pagado += centavos; aplicado += centavos
      fondo.restante -= centavos; fondo.aplicado += centavos
      await tx.pedido.update({ where: { id: pedido.id }, data: { totalPagado: pagado / 100,
        saldo: saldo / 100, estadoPago: calcularEstadoPago(pedido.total, pagado / 100, pedido.estadoEntrega ?? 'ENTREGADO') } })
      await registrarReceivableEntry(tx, { pedidoId: pedido.id, facturaId: pedido.factura?.id,
        clienteId, tipo: 'PAGO', monto: montoAplicar, saldoResultante: saldo / 100,
        totalPagadoResultante: pagado / 100, offlineId: offlineId ?? undefined })
      if (pedido.factura) {
        const factura = await tx.factura.update({ where: { id: pedido.factura.id },
          data: { saldo: { decrement: montoAplicar }, montoPagado: { increment: montoAplicar } } })
        await tx.factura.update({ where: { id: factura.id }, data: {
          estado: Number(factura.saldo) <= 0 ? 'PAGADA' : Number(factura.montoPagado) > 0 ? 'PARCIAL' : 'EMITIDA' } })
        if (!sinEspejo) {
          const numero = await getNextNumero(tx, { model: 'abono', field: 'numero' })
          const abono = await tx.abono.create({ data: { numero: `ABO-${numero.toString().padStart(5, '0')}`,
            facturaId: factura.id, clienteId, pedidoId: pedido.id, monto: montoAplicar,
            metodoPago: fondo.metodo, origenCobro: 'ESPEJO_PAGO', pagoOrigenId: pago.id } })
          if (fondo.metodo === 'BONO') {
            await logAudit({
              id: idConsumoBonoAbono(abono.id), entidad: 'Abono', registroId: abono.id,
              accion: 'CREATE', usuarioId,
              datos: { operacion: OPERACION_CONSUMO_BONO, clienteId,
                monto: montoAplicar, metodo: 'BONO', pagoOrigenId: pago.id },
            }, tx)
          }
        }
      }
    }
    if (aplicado > 0) {
      pagosAplicados.push({ pedidoId: pedido.id, numero: pedido.numero, montoAplicado: aplicado / 100,
        saldoRestante: saldo / 100, facturaId: pedido.factura?.id, facturaNumero: pedido.factura?.numero, abonoCreado: !!pedido.factura && !sinEspejo })
      if (shouldFireCulminado(pedido.estadoEntrega ?? 'ENTREGADO', calcularEstadoPago(pedido.total, pagado / 100, pedido.estadoEntrega ?? 'ENTREGADO'))) culminados.push({ pedidoId: pedido.id, numero: pedido.numero })
    }
  }
  return { pagosAplicados, culminados }
}

/**
 * D.6 / #524: el sobrante del cobro se acredita como saldo a favor y se registra como ingreso
 * propio, por medio, ligado a la auditoría del cobro. BONO ya era crédito: no es dinero nuevo.
 * Devuelve lo acreditado (0 para la venta sin cliente o sin sobrante).
 */
export async function acreditarSobranteSaldoFavor(tx: Prisma.TransactionClient, input: {
  clienteId: string; fondos: FondoCobro[]; offlineId?: string | null; auditoriaId?: string | null; usuarioId?: string | null
  esConsumidorFinal: boolean
  /** #561: origen propio del excedente de pago al crear un pedido. Ausente: sobrante de «Cobrar fiado». */
  origen?: string
  /** #1224: sobrante de un cobro en ruta: embarque de captura y quién lo recibió (cuadre del repartidor). */
  captura?: { embarqueId: string | null; recibidoPorId: string | null }
}): Promise<number> {
  const sobrante = input.fondos.reduce((sum, f) => sum + f.restante, 0) / 100
  if (sobrante <= 0 || input.esConsumidorFinal) return 0
  await fijarUsuarioDeCambio(tx, input.usuarioId)
  await tx.cliente.update({ where: { id: input.clienteId }, data: { saldoFavor: { increment: sobrante } } })
  for (const f of input.fondos) {
    if (f.restante <= 0 || f.metodo === 'BONO') continue
    await tx.ingresoSaldoFavor.create({ data: { clienteId: input.clienteId, metodo: f.metodo, monto: f.restante / 100,
      origen: input.origen ?? 'PAGAR_FIADO', offlineId: input.offlineId ?? null, auditoriaId: input.auditoriaId ?? null, createdById: input.usuarioId ?? null,
      ...(input.captura ? { embarqueId: input.captura.embarqueId, recibidoPorId: input.captura.recibidoPorId } : {}) } })
  }
  return sobrante
}
