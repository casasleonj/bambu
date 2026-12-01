import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { testPrisma, disconnect } from './setup'

// Shared disposable fixture, not the application command or schema.
describe('#865 F2a concurrent persistent candidate', () => {
  beforeAll(() => {
    const url = new URL(process.env.DATABASE_URL ?? '')
    if (process.env.NODE_ENV !== 'test' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.pathname !== '/bambu') throw new Error('Local disposable DB required')
  })
  afterAll(disconnect)

  it('serializes two connections, persists retry identity and rejects stale payment', async () => {
    const table = Prisma.raw('"f2_865_' + randomUUID().replace(/-/g,'') + '"')
    await testPrisma.$executeRaw(Prisma.sql`CREATE TABLE ${table} (id integer PRIMARY KEY, paid integer NOT NULL, transferred integer NOT NULL, request_key text UNIQUE, worker text, CHECK (paid >= 0 AND transferred >= 0 AND paid+transferred <= 50000))`)
    try {
      await testPrisma.$executeRaw(Prisma.sql`INSERT INTO ${table} VALUES (1,0,0,NULL,NULL)`)
      await testPrisma.$transaction(async first => {
        const [owner] = await first.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`
        await first.$executeRaw(Prisma.sql`UPDATE ${table} SET transferred=50000, request_key='k', worker='w' WHERE id=1 AND paid=0 AND transferred=0`)
        await expect(testPrisma.$transaction(async second => {
          const [other] = await second.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`
          expect(other.pid).not.toBe(owner.pid)
          await second.$executeRaw`SET LOCAL lock_timeout = '500ms'`
          await second.$queryRaw(Prisma.sql`SELECT id FROM ${table} WHERE id=1 FOR UPDATE`)
        })).rejects.toThrow(/lock timeout|55P03/i)
      }, {timeout:15000})
      // New transaction after commit: response may have been lost.
      await testPrisma.$transaction(async retry => {
        const [row] = await retry.$queryRaw<Array<{paid:number;transferred:number;request_key:string;worker:string}>>(Prisma.sql`SELECT paid, transferred, request_key, worker FROM ${table} WHERE id=1 FOR UPDATE`)
        expect(row).toEqual({paid:0,transferred:50000,request_key:'k',worker:'w'})
        expect(row.request_key === 'k' && row.worker === 'w' && row.transferred === 50000).toBe(true)
        expect(row.request_key === 'k' && row.worker === 'other').toBe(false)
        expect(await retry.$executeRaw(Prisma.sql`UPDATE ${table} SET transferred=50000, request_key='k2' WHERE id=1 AND transferred=0 AND paid=0`)).toBe(0)
        expect(await retry.$executeRaw(Prisma.sql`UPDATE ${table} SET paid=50000 WHERE id=1 AND transferred=0 AND paid=0`)).toBe(0)
      })
    } finally {
      await testPrisma.$executeRaw(Prisma.sql`DROP TABLE ${table}`)
    }
  })
})
