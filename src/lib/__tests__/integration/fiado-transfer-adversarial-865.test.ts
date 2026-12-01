import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testPrisma, disconnect } from './setup'

// Candidate constraints only, not application service or production schema.
describe('#865 F2a adversarial PostgreSQL fixtures', () => {
  beforeAll(() => {
    const url = new URL(process.env.DATABASE_URL ?? '')
    if (process.env.NODE_ENV !== 'test' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.pathname !== '/bambu') {
      throw new Error('Disposable local database required')
    }
  })
  afterAll(disconnect)

  it('distinguishes identical retry, conflicting payload and duplicate obligation', async () => {
    await testPrisma.$transaction(async tx => {
      await tx.$executeRaw`CREATE TEMP TABLE f2_retry_865 (key text PRIMARY KEY, obligation text UNIQUE NOT NULL, worker text NOT NULL, amount integer NOT NULL CHECK (amount > 0)) ON COMMIT DROP`
      expect(await tx.$executeRaw`INSERT INTO f2_retry_865 VALUES ('k','p','w',50000)`).toBe(1)
      expect(await tx.$executeRaw`INSERT INTO f2_retry_865 VALUES ('k','p','w',50000) ON CONFLICT DO NOTHING`).toBe(0)
      expect(await tx.$executeRaw`INSERT INTO f2_retry_865 VALUES ('k','p','other',40000) ON CONFLICT DO NOTHING`).toBe(0)
      expect(await tx.$executeRaw`INSERT INTO f2_retry_865 VALUES ('new','p','w',50000) ON CONFLICT DO NOTHING`).toBe(0)
      const [row] = await tx.$queryRaw<Array<{ identical: boolean; conflicting: boolean; amount: number }>>`
        SELECT (obligation='p' AND worker='w' AND amount=50000) AS identical,
          NOT (obligation='p' AND worker='other' AND amount=40000) AS conflicting, amount
        FROM f2_retry_865 WHERE key='k'
      `
      expect(row).toEqual({ identical: true, conflicting: true, amount: 50000 })
    })
  })

  it('rejects stale version after payment and preserves prior historical cut', async () => {
    await testPrisma.$transaction(async tx => {
      await tx.$executeRaw`CREATE TEMP TABLE f2_order_865 (delivered integer, paid integer, transferred integer, version integer, CHECK (paid >= 0 AND transferred >= 0 AND paid+transferred <= delivered)) ON COMMIT DROP`
      await tx.$executeRaw`INSERT INTO f2_order_865 VALUES (60000,5000,0,1)`
      await tx.$executeRaw`UPDATE f2_order_865 SET paid=15000, version=2`
      expect(await tx.$executeRaw`UPDATE f2_order_865 SET transferred=55000 WHERE version=1`).toBe(0)
      expect(await tx.$executeRaw`UPDATE f2_order_865 SET transferred=45000, version=3 WHERE version=2 AND delivered-paid-transferred=45000`).toBe(1)
      const [row] = await tx.$queryRaw<Array<{ balance: number; paid: number; transferred: number }>>`SELECT delivered-paid-transferred AS balance, paid, transferred FROM f2_order_865`
      expect(row).toEqual({ balance: 0, paid: 15000, transferred: 45000 })
      const cuts = await tx.$queryRaw<Array<{ balance: number }>>`
        SELECT 60000-15000-CASE WHEN cut > transfer_at THEN 45000 ELSE 0 END AS balance
        FROM (VALUES (1,2),(2,2),(3,2)) AS cuts(cut,transfer_at) ORDER BY cut
      `
      expect(cuts.map(x=>x.balance)).toEqual([45000,45000,0])
    })
  })
})
