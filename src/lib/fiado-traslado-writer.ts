import { Prisma } from '@prisma/client'
import type { TransferRequest } from './fiado-traslado-command'
import type { calculateFiadoTransfer } from './fiado-traslado-contract'

type CalculatedTransfer = ReturnType<typeof calculateFiadoTransfer>

/** Escritor interno de las filas de un traslado (#865 F2b). NO es un punto de entrada:
 * el adaptador de producción lo llama solo después de la compuerta de activación, que hoy
 * está cerrada. Existe como módulo aparte para poder probar su atomicidad en PostgreSQL real
 * sin abrir la compuerta. Debe ejecutarse dentro de una transacción con los bloqueos
 * CARTERA → PEDIDO ya tomados y la autorización ya verificada.
 */
export async function writeTransferRows(
  tx: Prisma.TransactionClient, request: TransferRequest, fingerprint: string, amounts: CalculatedTransfer,
) {
  const money = new Prisma.Decimal(amounts.amount).div(100)
  const debt = await tx.deudaTrabajador.create({ data: {
    trabajadorId: request.workerId, pedidoId: request.pedidoId,
    createdById: request.actorId, tipo: 'FIADO_NO_COBRADO',
    montoOriginal: money, montoPendiente: money, descripcion: request.reason,
  } })
  const changed = await tx.responsibilityCase.updateMany({
    where: { id: request.caseId, pedidoId: request.pedidoId, estado: 'ABIERTA', tipo: 'FIADO_NO_COBRADO' },
    data: { trabajadorId: request.workerId, estado: 'RESUELTA_CON_CARGO', autorizadoPorId: request.authorizerId,
      resueltoPorId: request.actorId, resueltoAt: new Date(), hechoEconomicoId: debt.id, hechoEconomicoTipo: 'DEUDA' },
  })
  if (changed.count !== 1) throw new Error('STALE_TRANSFER_CASE')
  await tx.fiadoTraslado.create({ data: {
    pedidoId: request.pedidoId, caseId: request.caseId, debtId: debt.id, workerId: request.workerId,
    actorId: request.actorId, authorizerId: request.authorizerId, requestKey: request.key,
    fingerprint, motivo: request.reason, monto: money,
  } })
  const updated = await tx.pedido.updateMany({
    where: { id: request.pedidoId, updatedAt: new Date(request.version), totalTrasladado: 0,
      saldo: money, estadoEntrega: 'ENTREGADO', disputaAbierta: false },
    data: { totalTrasladado: money, saldo: new Prisma.Decimal(amounts.saldo).div(100) },
  })
  if (updated.count !== 1) throw new Error('STALE_TRANSFER_VERSION')
  return { debtId: debt.id, amount: amounts.amount }
}
