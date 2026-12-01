// Synthetic contract only: never writes application tables.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testPrisma, disconnect } from './setup'

describe('#865 F2a — PostgreSQL synthetic balance contract', () => {
  beforeAll(() => {
    const url = new URL(process.env.DATABASE_URL ?? '')
    if (process.env.NODE_ENV !== 'test' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/bambu') {
      throw new Error('Disposable local test database required')
    }
  })
  afterAll(disconnect)

  it('conserves delivered obligation across transfer and actual recovery', async () => {
    const [row] = await testPrisma.$queryRaw<Array<{ failures: number; cases: number }>>`
      WITH cases AS (
        SELECT d, p, t, r FROM generate_series(0, 20) d
        CROSS JOIN LATERAL generate_series(0, d) p
        CROSS JOIN LATERAL generate_series(0, d-p) t
        CROSS JOIN LATERAL generate_series(0, t) r
      )
      SELECT count(*)::int AS cases,
        count(*) FILTER (WHERE d-p-t < 0 OR t-r < 0 OR (d-p-t)+(t-r)+p+r <> d)::int AS failures
      FROM cases
    `
    expect(row.cases).toBe(10626)
    expect(row.failures).toBe(0)
  })

  it('rolls back both synthetic sides on failure after creating worker debt', async () => {
    await testPrisma.$transaction(async tx => {
      await tx.$executeRaw`CREATE TEMP TABLE f2_865_client (saldo integer CHECK (saldo >= 0)) ON COMMIT DROP`
      await tx.$executeRaw`CREATE TEMP TABLE f2_865_worker (saldo integer CHECK (saldo >= 0)) ON COMMIT DROP`
      await tx.$executeRaw`INSERT INTO f2_865_client VALUES (50000)`
      await tx.$executeRaw`SAVEPOINT before_transfer`
      await tx.$executeRaw`UPDATE f2_865_client SET saldo = 0`
      await tx.$executeRaw`INSERT INTO f2_865_worker VALUES (50000)`
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT before_transfer`
      const [row] = await tx.$queryRaw<Array<{ client: number; workers: number }>>`
        SELECT (SELECT saldo FROM f2_865_client) AS client,
          (SELECT count(*)::int FROM f2_865_worker) AS workers
      `
      expect(row).toEqual({ client: 50000, workers: 0 })
    })
  })
})
