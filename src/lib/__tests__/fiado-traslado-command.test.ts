import { describe, expect, it, vi } from 'vitest'
import { executeFiadoTransfer, type TransferRequest, type TransferTransaction, type TransferStore } from '../fiado-traslado-command'

const request: TransferRequest = { pedidoId: 'p', caseId: 'c', workerId: 'w', actorId: 'a', authorizerId: 'a', reason: 'Documented responsibility', key: 'k', version: 'v1' }
function fixture() {
  const tx = {
    authorizeAndLock: vi.fn<TransferTransaction['authorizeAndLock']>().mockResolvedValue(undefined),
    findCommitted: vi.fn<TransferTransaction['findCommitted']>().mockResolvedValue(null),
    readEligible: vi.fn<TransferTransaction['readEligible']>().mockResolvedValue({ total: 60000, delivered: 60000, paid: 10000, transferred: 0, version: 'v1' }),
    persist: vi.fn<TransferTransaction['persist']>().mockResolvedValue({ debtId: 'd', amount: 50000 }),
  }
  const store: TransferStore = { transaction: async fn => fn(tx) }
  return { tx, store }
}
describe('isolated transfer orchestration (mock adapter)', () => {
  it('authorizes before reading and persists the exact amount', async () => {
    const { tx, store } = fixture()
    expect(await executeFiadoTransfer(store, request)).toEqual({ debtId: 'd', amount: 50000 })
    expect(tx.authorizeAndLock.mock.invocationCallOrder[0]).toBeLessThan(tx.findCommitted.mock.invocationCallOrder[0])
    expect(tx.persist).toHaveBeenCalledWith(request, expect.any(String), { amount: 50000, totalPaid: 10000, transferred: 50000, saldo: 0 })
  })
  it('replays identical committed request and rejects contradictory payload', async () => {
    const { tx, store } = fixture()
    await executeFiadoTransfer(store, request)
    const fingerprint = tx.persist.mock.calls[0][1]
    tx.persist.mockClear()
    tx.readEligible.mockClear()
    tx.findCommitted.mockResolvedValue({ fingerprint, result: { debtId: 'd', amount: 50000 } })
    expect(await executeFiadoTransfer(store, request)).toEqual({ debtId: 'd', amount: 50000 })
    await expect(executeFiadoTransfer(store, { ...request, workerId: 'other' })).rejects.toThrow('TRANSFER_CONFLICT')
    expect(tx.persist).not.toHaveBeenCalled()
    expect(tx.readEligible).not.toHaveBeenCalled()
  })
  it('rejects stale version or denied authorization without writing', async () => {
    const { tx, store } = fixture()
    await expect(executeFiadoTransfer(store, { ...request, version: 'old' })).rejects.toThrow('STALE_TRANSFER_VERSION')
    tx.authorizeAndLock.mockRejectedValue(new Error('FORBIDDEN'))
    await expect(executeFiadoTransfer(store, request)).rejects.toThrow('FORBIDDEN')
    expect(tx.persist).not.toHaveBeenCalled()
  })
})
