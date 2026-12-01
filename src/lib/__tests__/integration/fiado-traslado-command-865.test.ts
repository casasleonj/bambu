import { afterAll, describe, expect, it } from 'vitest'
import { testPrisma, disconnect } from './setup'
import { executeFiadoTransfer, type TransferStore, type TransferRequest } from '../../fiado-traslado-command'

afterAll(disconnect)
describe('F2b command with PostgreSQL fixture (not production adapter)', () => {
  it('persists replay identity and rolls back a failed write', async () => {
    const url = new URL(process.env.DATABASE_URL ?? '')
    if (process.env.NODE_ENV !== 'test' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/bambu') throw new Error('Unsafe test database')
    await testPrisma.$transaction(async db => {
      await db.$executeRaw`CREATE TEMP TABLE transfer865_cmd (id text PRIMARY KEY, saldo integer NOT NULL, fingerprint text, debt integer NOT NULL DEFAULT 0) ON COMMIT DROP`
      await db.$executeRaw`INSERT INTO transfer865_cmd VALUES ('p', 50000, NULL, 0)`
      let fail = true
      const store: TransferStore = {
        transaction: async fn => {
          await db.$executeRaw`SAVEPOINT transfer_cmd`
          try {
            const result = await fn({
              authorizeAndLock: async req => {
                if (req.actorId !== 'admin') throw new Error('FORBIDDEN')
                await db.$queryRaw`SELECT id FROM transfer865_cmd WHERE id = ${req.pedidoId} FOR UPDATE`
              },
              findCommitted: async id => {
                const [row] = await db.$queryRaw<{fingerprint: string | null; debt: number}[]>`SELECT fingerprint, debt FROM transfer865_cmd WHERE id = ${id}`
                return row?.fingerprint ? { fingerprint: row.fingerprint, result: { debtId: 'd', amount: row.debt } } : null
              },
              readEligible: async () => ({ total: 60000, delivered: 60000, paid: 10000, transferred: 0, version: 'v1' }),
              persist: async (req, fingerprint, amounts) => {
                await db.$executeRaw`UPDATE transfer865_cmd SET saldo = ${amounts.saldo}, debt = ${amounts.amount}, fingerprint = ${fingerprint} WHERE id = ${req.pedidoId}`
                if (fail) throw new Error('INJECTED_FAILURE')
                return { debtId: 'd', amount: amounts.amount }
              },
            })
            await db.$executeRaw`RELEASE SAVEPOINT transfer_cmd`
            return result
          } catch (e) {
            await db.$executeRaw`ROLLBACK TO SAVEPOINT transfer_cmd`
            await db.$executeRaw`RELEASE SAVEPOINT transfer_cmd`
            throw e
          }
        },
      }
      const request: TransferRequest = { pedidoId: 'p', caseId: 'c', workerId: 'w', actorId: 'admin', authorizerId: 'admin', reason: 'Documented responsibility', key: 'k', version: 'v1' }
      await expect(executeFiadoTransfer(store, request)).rejects.toThrow('INJECTED_FAILURE')
      expect(await db.$queryRaw`SELECT saldo, debt, fingerprint FROM transfer865_cmd`).toEqual([{ saldo: 50000, debt: 0, fingerprint: null }])
      fail = false
      expect(await executeFiadoTransfer(store, request)).toEqual({ debtId: 'd', amount: 50000 })
      expect(await executeFiadoTransfer(store, request)).toEqual({ debtId: 'd', amount: 50000 })
      await expect(executeFiadoTransfer(store, { ...request, workerId: 'other' })).rejects.toThrow('TRANSFER_CONFLICT')
      expect(await db.$queryRaw`SELECT saldo, debt FROM transfer865_cmd`).toEqual([{ saldo: 0, debt: 50000 }])
    })
  })
})
