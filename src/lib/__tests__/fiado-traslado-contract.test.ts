import { describe, expect, it } from 'vitest'
import { calculateFiadoTransfer } from '../fiado-traslado-contract'

describe('F2b isolated transfer calculation', () => {
  it('preserves actual payment and extinguishes only delivered balance', () => {
    expect(calculateFiadoTransfer({ total: 60000, paid: 10000, delivered: 60000, transferred: 0 }))
      .toEqual({ amount: 50000, totalPaid: 10000, transferred: 50000, saldo: 0 })
    expect(calculateFiadoTransfer({ total: 60000, paid: 5000, delivered: 20000, transferred: 0 }))
      .toEqual({ amount: 15000, totalPaid: 5000, transferred: 15000, saldo: 40000 })
  })
  it('rejects duplicate, advance-only and invalid amounts', () => {
    expect(() => calculateFiadoTransfer({ total: 100, paid: 0, delivered: 100, transferred: 100 })).toThrow('TRANSFER_ALREADY_EXISTS')
    expect(() => calculateFiadoTransfer({ total: 100, paid: 50, delivered: 20, transferred: 0 })).toThrow('NO_EXIGIBLE_BALANCE')
    for (const total of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => calculateFiadoTransfer({ total, paid: 0, delivered: 0, transferred: 0 })).toThrow('INVALID_MONETARY_AMOUNT')
    }
  })
  it('conserves every eligible small integer balance', () => {
    for (let total = 1; total <= 30; total++) {
      for (let delivered = 1; delivered <= total; delivered++) {
        for (let paid = 0; paid < delivered; paid++) {
          const r = calculateFiadoTransfer({ total, delivered, paid, transferred: 0 })
          expect(r.totalPaid + r.transferred + r.saldo).toBe(total)
          expect(r.amount).toBe(delivered - paid)
          expect(r.saldo).toBe(total - delivered)
        }
      }
    }
  })
})
