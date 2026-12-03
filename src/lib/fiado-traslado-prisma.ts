import { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { authorizeTransferInTransaction } from './fiado-traslado-prisma-authorization'
import { executeFiadoTransfer, type TransferRequest, type TransferStore, type TransferTransaction } from './fiado-traslado-command'
import { writeTransferRows } from './fiado-traslado-writer'
import { leerExigibles } from './entregas-exigibles-db'
import { valorEntregadoPedidoCentavos } from './valor-entregado-pedido'

const cents = (n: Prisma.Decimal) => n.mul(100).toNumber()

/** Lo único que el adaptador necesita de la base: abrir una transacción y revertirla si algo lanza.
 * PrismaClient lo cumple; las pruebas lo cumplen con un SAVEPOINT dentro de una transacción externa. */
export interface TransactionRunner {
  $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>
}

type Persist = TransferTransaction['persist']
type TransferAmountsResult = Parameters<Persist>[2]

/** Compuerta de activación: SIEMPRE cerrada hasta un cambio de activación revisado aparte
 * (consumidores, nómina y recuperación compatibles). Nunca se deriva de datos del llamador. */
const activationApproved = (): boolean => false

/** Solo lectura, para que la ruta responda antes de abrir ningún caso mientras la activación siga cerrada. */
export const fiadoTrasladoActivado = (): boolean => activationApproved()

function buildStore(runner: TransactionRunner, authenticatedActorId: string, persist: (tx: Prisma.TransactionClient) => Persist): TransferStore {
  return {
    transaction: fn => runner.$transaction(async tx => fn({
      authorizeAndLock: async request => {
        const initial = await tx.pedido.findUniqueOrThrow({ where: { id: request.pedidoId }, select: { clienteId: true } })
        await acquireAdvisoryLockTx(tx, 'CARTERA', initial.clienteId)
        await acquireAdvisoryLockTx(tx, 'PEDIDO', request.pedidoId)
        const current = await tx.pedido.findUniqueOrThrow({ where: { id: request.pedidoId }, select: { clienteId: true } })
        if (current.clienteId !== initial.clienteId) throw new Error('STALE_TRANSFER_CLIENT')
        await authorizeTransferInTransaction(tx, request, authenticatedActorId)
        // El trabajador no puede desactivarse y el caso no puede resolverse en paralelo mientras dura esta operación.
        await tx.$queryRaw`SELECT id FROM "Trabajador" WHERE id = ${request.workerId} FOR SHARE`
        await tx.$queryRaw`SELECT id FROM "ResponsibilityCase" WHERE id = ${request.caseId} FOR UPDATE`
      },
      findCommitted: async (pedidoId, key) => {
        // Idempotencia global: la clave identifica la operación aunque se reutilice con otro pedido.
        const row = await tx.fiadoTraslado.findFirst({ where: { OR: [{ pedidoId }, { requestKey: key }] } })
        return row ? { fingerprint: row.fingerprint, result: { debtId: row.debtId, amount: cents(row.monto) } } : null
      },
      readEligible: async request => {
        const pedido = await tx.pedido.findUniqueOrThrow({ where: { id: request.pedidoId }, include: { items: true } })
        const caso = await tx.responsibilityCase.findUniqueOrThrow({ where: { id: request.caseId } })
        const worker = await tx.trabajador.findUniqueOrThrow({ where: { id: request.workerId } })
        if (pedido.estadoEntrega !== 'ENTREGADO' || pedido.disputaAbierta ||
            caso.pedidoId !== pedido.id || caso.tipo !== 'FIADO_NO_COBRADO' ||
            caso.estado !== 'ABIERTA' || !worker.activo ||
            (caso.trabajadorId && caso.trabajadorId !== worker.id)) throw new Error('INELIGIBLE_TRANSFER')
        // Reutiliza las definiciones vigentes de entregado y exigible. Si no coinciden no se asume
        // deuda cero ni se traslada un importe dudoso: queda «Por conciliar».
        const delivered = valorEntregadoPedidoCentavos(pedido)
        const exigible = Math.round(((await leerExigibles(tx, { id: pedido.id })).get(pedido.id) ?? 0) * 100)
        if (exigible !== Math.max(0, delivered - cents(pedido.totalPagado))) throw new Error('EXIGIBLE_MISMATCH')
        return { total: cents(pedido.total), paid: cents(pedido.totalPagado), delivered, transferred: cents(pedido.totalTrasladado), version: pedido.updatedAt.toISOString() }
      },
      persist: persist(tx),
    })),
  }
}

/** Adaptador interno. Sin ruta ni activación de producción: persistir lanza TRANSFER_ACTIVATION_BLOCKED. */
export function createFiadoTransferStore(runner: TransactionRunner, authenticatedActorId: string): TransferStore {
  return buildStore(runner, authenticatedActorId, tx => async (request: TransferRequest, fingerprint: string, amounts: TransferAmountsResult) => {
    if (!activationApproved()) throw new Error('TRANSFER_ACTIVATION_BLOCKED')
    return writeTransferRows(tx, request, fingerprint, amounts)
  })
}

/** SOLO PRUEBAS: mismo adaptador con el escritor abierto. No importar desde código de producto. */
export function createFiadoTransferStoreForTests(runner: TransactionRunner, authenticatedActorId: string): TransferStore {
  return buildStore(runner, authenticatedActorId, tx => (request, fingerprint, amounts) => writeTransferRows(tx, request, fingerprint, amounts))
}

export function executeInternalFiadoTransfer(runner: TransactionRunner, authenticatedActorId: string, request: TransferRequest) {
  return executeFiadoTransfer(createFiadoTransferStore(runner, authenticatedActorId), request)
}
