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
      persist: async () => {
        // Fail closed until F2c, payroll isolation, and migration activation are verified.
        throw new Error('TRANSFER_ACTIVATION_BLOCKED')
      },
    })),
  }
}

export function executeInternalFiadoTransfer(prisma: PrismaClient, authenticatedActorId: string, request: TransferRequest) {
  return executeFiadoTransfer(createFiadoTransferStore(prisma, authenticatedActorId), request)
}
