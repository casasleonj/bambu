import { Prisma, type PrismaClient } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { authorizeTransferInTransaction } from './fiado-traslado-prisma-authorization'
import { executeFiadoTransfer, type TransferRequest, type TransferStore } from './fiado-traslado-command'

const cents = (n: Prisma.Decimal) => n.mul(100).toNumber()

/** Internal adapter. No route or production activation. */
export function createFiadoTransferStore(prisma: PrismaClient, authenticatedActorId: string): TransferStore {
  return {
    transaction: fn => prisma.$transaction(async tx => fn({
      authorizeAndLock: async request => {
        const initial = await tx.pedido.findUniqueOrThrow({ where: { id: request.pedidoId }, select: { clienteId: true } })
        await acquireAdvisoryLockTx(tx, 'CARTERA', initial.clienteId)
        await acquireAdvisoryLockTx(tx, 'PEDIDO', request.pedidoId)
        const current = await tx.pedido.findUniqueOrThrow({ where: { id: request.pedidoId }, select: { clienteId: true } })
        if (current.clienteId !== initial.clienteId) throw new Error('STALE_TRANSFER_CLIENT')
        await authorizeTransferInTransaction(tx, request, authenticatedActorId)
      },
      findCommitted: async pedidoId => {
        const row = await tx.fiadoTraslado.findUnique({ where: { pedidoId } })
        return row ? { fingerprint: row.fingerprint, result: { debtId: row.debtId, amount: cents(row.monto) } } : null
      },
      readEligible: async request => {
        const pedido = await tx.pedido.findUniqueOrThrow({ where: { id: request.pedidoId } })
        const caso = await tx.responsibilityCase.findUniqueOrThrow({ where: { id: request.caseId } })
        const worker = await tx.trabajador.findUniqueOrThrow({ where: { id: request.workerId } })
        if (pedido.estadoEntrega !== 'ENTREGADO' || pedido.disputaAbierta ||
            caso.pedidoId !== pedido.id || caso.tipo !== 'FIADO_NO_COBRADO' ||
            caso.estado !== 'ABIERTA' || !worker.activo ||
            (caso.trabajadorId && caso.trabajadorId !== worker.id)) throw new Error('INELIGIBLE_TRANSFER')
        return { total: cents(pedido.total), paid: cents(pedido.totalPagado), delivered: cents(pedido.total), transferred: cents(pedido.totalTrasladado), version: pedido.updatedAt.toISOString() }
      },
      persist: async (request, fingerprint, amounts) => {
        // Keep the production entry point closed. The writer below is isolated
        // for transaction tests until consumers and payroll are compatible.
        return persistTransferBlocked(tx, request, fingerprint, amounts)
      },
    })),
  }
}

export function executeInternalFiadoTransfer(prisma: PrismaClient, authenticatedActorId: string, request: TransferRequest) {
  return executeFiadoTransfer(createFiadoTransferStore(prisma, authenticatedActorId), request)
}

type CalculatedTransfer = ReturnType<typeof import('./fiado-traslado-contract').calculateFiadoTransfer>

/** Internal writer; intentionally not exported or reachable for nonzero transfers. */
async function persistTransferBlocked(
  tx: Prisma.TransactionClient, request: TransferRequest, fingerprint: string, amounts: CalculatedTransfer,
) {
  // This query is intentionally always false until a separately reviewed
  // activation change. Never derive activation from caller input.
  const activationApproved = (): boolean => false
  if (!activationApproved()) throw new Error('TRANSFER_ACTIVATION_BLOCKED')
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
