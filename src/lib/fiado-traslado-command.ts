import { calculateFiadoTransfer, type TransferAmounts } from './fiado-traslado-contract'

export interface TransferRequest {
  pedidoId: string
  caseId: string
  workerId: string
  actorId: string
  authorizerId: string
  reason: string
  key: string
  version: string
}
export interface TransferResult { debtId: string; amount: number }
export interface TransferTransaction {
  authorizeAndLock(request: TransferRequest): Promise<void>
  findCommitted(pedidoId: string, key: string): Promise<{ fingerprint: string; result: TransferResult } | null>
  readEligible(request: TransferRequest): Promise<TransferAmounts & { version: string }>
  persist(request: TransferRequest, fingerprint: string, amounts: ReturnType<typeof calculateFiadoTransfer>): Promise<TransferResult>
}
export interface TransferStore {
  /** Adapter must own a single transaction and rollback on any thrown error. */
  transaction<T>(fn: (tx: TransferTransaction) => Promise<T>): Promise<T>
}
/** Unwired orchestration. Database adapter and permission enforcement remain mandatory. */
export async function executeFiadoTransfer(store: TransferStore, request: TransferRequest): Promise<TransferResult> {
  if (![request.pedidoId, request.caseId, request.workerId, request.actorId, request.authorizerId, request.reason, request.key, request.version].every(s => typeof s === 'string' && s.trim().length > 0)) {
    throw new Error('INVALID_TRANSFER_REQUEST')
  }
  if (request.key.length > 256 || request.reason.length > 4000) throw new Error('INVALID_TRANSFER_REQUEST')
  const fingerprint = JSON.stringify([request.pedidoId, request.caseId, request.workerId, request.actorId, request.authorizerId, request.reason, request.key, request.version])
  return store.transaction(async tx => {
    await tx.authorizeAndLock(request)
    const committed = await tx.findCommitted(request.pedidoId, request.key)
    if (committed) {
      if (committed.fingerprint !== fingerprint) throw new Error('TRANSFER_CONFLICT')
      return committed.result
    }
    const snapshot = await tx.readEligible(request)
    if (snapshot.version !== request.version) throw new Error('STALE_TRANSFER_VERSION')
    const amounts = calculateFiadoTransfer(snapshot)
    return tx.persist(request, fingerprint, amounts)
  })
}
