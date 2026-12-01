import { describe, expect, it } from 'vitest'

// Synthetic specification only: not an implementation of the transfer service.
describe('#865 F2a monetary contract (synthetic)', () => {
  it('conserves delivered value across payment, transfer and recovery', () => {
    let cases = 0
    for (let delivered = 0; delivered <= 100; delivered++) {
      for (let paid = 0; paid <= delivered; paid++) {
        for (let transferred = 0; transferred <= delivered - paid; transferred++) {
          const client = delivered - paid - transferred
          for (const recovered of [0, Math.floor(transferred / 2), transferred]) {
            const worker = transferred - recovered
            if (client < 0 || worker < 0 || client + worker + paid + recovered !== delivered) {
              throw new Error(JSON.stringify({ delivered, paid, transferred, recovered }))
            }
            cases++
          }
        }
      }
    }
    expect(cases).toBe(530553)
  })
  it('excludes undelivered merchandise and preserves actual cash', () => {
    const total = 60000
    const delivered = 20000
    const paid = 5000
    const transferred = delivered - paid
    expect(transferred).toBe(15000)
    expect(total - delivered).toBe(40000)
    expect(delivered - paid - transferred).toBe(0)
    expect(paid).toBe(5000)
  })
})
