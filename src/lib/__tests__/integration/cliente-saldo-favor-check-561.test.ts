// @tests #561 — `chk_cliente_saldo_favor_nonneg`: `Cliente.saldoFavor >= 0` en Postgres real.
// La migración es aditiva e idempotente (NOT VALID + VALIDATE con guarda por `pg_constraint`).
// Cubre: existencia/validación, rechazo de INSERT y UPDATE negativos, cero/positivo permitidos,
// reejecución de la migración y que un UPDATE fallido no deje rastro (rollback de la transacción).
// Las carreras de devolución/creación y el rollback de negocio viven en
// `devolver-saldo-favor-560.test.ts` y `aplicar-saldo-favor-561.test.ts`; al aplicarse este CHECK
// en la base sintética, esas pruebas también lo atraviesan.
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { describe, it, expect, afterAll } from 'vitest'
import { testPrisma, disconnect, createTestCliente } from './setup'

const FASES = ['r1_add', 'r2_validate'].map(fase => readFileSync(resolve(
  process.cwd(),
  `prisma/migrations/20261223_cliente_saldo_favor_nonneg_561_${fase}/migration.sql`,
), 'utf8'))

const ERROR_CHECK = {
  code: 'P2010',
  meta: { code: '23514', message: expect.stringContaining('"chk_cliente_saldo_favor_nonneg"') },
}

type FilaConstraint = { conname: string; convalidated: boolean; definicion: string }

async function constraint() {
  return testPrisma.$queryRaw<FilaConstraint[]>`
    SELECT conname, convalidated, pg_get_constraintdef(oid) AS definicion
    FROM pg_constraint
    WHERE conrelid = 'public."Cliente"'::regclass
      AND conname = 'chk_cliente_saldo_favor_nonneg'
  `
}

describe('chk_cliente_saldo_favor_nonneg — Cliente.saldoFavor >= 0', () => {
  afterAll(async () => { await disconnect() })

  it('existe en pg_constraint y está validada', async () => {
    const filas = await constraint()
    expect(filas).toHaveLength(1)
    expect(filas[0].convalidated).toBe(true)
    expect(filas[0].definicion).toBe('CHECK (("saldoFavor" >= (0)::numeric))')
  })

  it('rechaza INSERT con saldoFavor negativo', async () => {
    const telefono = `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`
    await expect(
      testPrisma.$executeRaw`INSERT INTO "Cliente" ("id", "nombre", "telefono", "saldoFavor", "updatedAt")
        VALUES (${randomUUID()}, 'Negativo CHECK 561', ${telefono}, -0.01, now())`,
    ).rejects.toMatchObject(ERROR_CHECK)
  })

  it('rechaza UPDATE que deja saldoFavor negativo y no cambia el saldo', async () => {
    const c = await createTestCliente('check-neg')
    await expect(
      testPrisma.$executeRaw`UPDATE "Cliente" SET "saldoFavor" = -1 WHERE "id" = ${c.id}`,
    ).rejects.toMatchObject(ERROR_CHECK)
    const despues = await testPrisma.cliente.findUniqueOrThrow({ where: { id: c.id }, select: { saldoFavor: true } })
    expect(Number(despues.saldoFavor)).toBe(0)
  })

  it('dentro de una transacción, un UPDATE negativo revierte y conserva el saldo', async () => {
    const c = await createTestCliente('check-rollback')
    await testPrisma.cliente.update({ where: { id: c.id }, data: { saldoFavor: 50 } })
    await expect(
      testPrisma.$transaction(async (tx) => {
        await tx.cliente.update({ where: { id: c.id }, data: { saldoFavor: 10 } })
        await tx.$executeRaw`UPDATE "Cliente" SET "saldoFavor" = -5 WHERE "id" = ${c.id}`
      }),
    ).rejects.toMatchObject(ERROR_CHECK)
    const despues = await testPrisma.cliente.findUniqueOrThrow({ where: { id: c.id }, select: { saldoFavor: true } })
    expect(Number(despues.saldoFavor)).toBe(50)
  })

  it('permite cero y valores positivos', async () => {
    const c = await createTestCliente('check-ok')
    const inicial = await testPrisma.cliente.findUniqueOrThrow({ where: { id: c.id }, select: { saldoFavor: true } })
    expect(Number(inicial.saldoFavor)).toBe(0)
    await testPrisma.cliente.update({ where: { id: c.id }, data: { saldoFavor: 12.34 } })
    const positivo = await testPrisma.cliente.findUniqueOrThrow({ where: { id: c.id }, select: { saldoFavor: true } })
    expect(Number(positivo.saldoFavor)).toBe(12.34)
    await testPrisma.cliente.update({ where: { id: c.id }, data: { saldoFavor: 0 } })
  })

  it('la migración se puede reejecutar dos veces sin error', async () => {
    for (let intento = 0; intento < 2; intento++) {
      for (const fase of FASES) await testPrisma.$executeRawUnsafe(fase)
    }
    const filas = await constraint()
    expect(filas).toHaveLength(1)
    expect(filas[0].convalidated).toBe(true)
  })
})
