// @tests #1029 HU-03: el cierre exige producción reportada o la marca «Ese día no se produjo».
import { describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { exigeProduccionAlCerrar, exigirProduccionReportada, ProduccionFaltanteError } from './cierre-produccion-requerida'

const HOY = '2026-03-14'

describe('exigeProduccionAlCerrar (#1029)', () => {
  it('bloquea un día reciente sin producción y sin la marca', () => {
    expect(exigeProduccionAlCerrar({ fecha: HOY, hoy: HOY, hayProduccion: false, sinProduccion: false })).toBe(true)
    expect(exigeProduccionAlCerrar({ fecha: '2026-02-12', hoy: HOY, hayProduccion: false, sinProduccion: false })).toBe(true)
  })
  it('no bloquea con producción reportada', () => {
    expect(exigeProduccionAlCerrar({ fecha: HOY, hoy: HOY, hayProduccion: true, sinProduccion: false })).toBe(false)
  })
  it('no bloquea con «Ese día no se produjo» marcado', () => {
    expect(exigeProduccionAlCerrar({ fecha: HOY, hoy: HOY, hayProduccion: false, sinProduccion: true })).toBe(false)
  })
  it('no bloquea un cliente anterior que no declara la marca (compatibilidad)', () => {
    expect(exigeProduccionAlCerrar({ fecha: HOY, hoy: HOY, hayProduccion: false, sinProduccion: undefined })).toBe(false)
  })
  it('no bloquea un día de más de 30 días: allí no se puede reportar producción ni marcar la casilla', () => {
    expect(exigeProduccionAlCerrar({ fecha: '2026-02-11', hoy: HOY, hayProduccion: false, sinProduccion: false })).toBe(false)
  })
})

describe('exigirProduccionReportada (servidor, #1029)', () => {
  const txCon = (n: number) => ({ produccion: { count: vi.fn(async () => n) } }) as unknown as Prisma.TransactionClient
  it('lanza ProduccionFaltanteError si no hay producciones ese día y la pantalla no marcó la casilla', async () => {
    const tx = txCon(0)
    await expect(exigirProduccionReportada(tx, { fecha: HOY, hoy: HOY, sinProduccion: false })).rejects.toBeInstanceOf(ProduccionFaltanteError)
    expect(tx.produccion.count).toHaveBeenCalledWith({ where: { fecha: { gte: new Date('2026-03-14T05:00:00Z'), lt: new Date('2026-03-15T05:00:00Z') } } })
  })
  it('deja pasar con producciones registradas', async () => {
    await expect(exigirProduccionReportada(txCon(2), { fecha: HOY, hoy: HOY, sinProduccion: false })).resolves.toBeUndefined()
  })
  it('no consulta nada con la casilla marcada o sin la marca declarada', async () => {
    for (const sinProduccion of [true, undefined]) {
      const tx = txCon(0)
      await expect(exigirProduccionReportada(tx, { fecha: HOY, hoy: HOY, sinProduccion })).resolves.toBeUndefined()
      expect(tx.produccion.count).not.toHaveBeenCalled()
    }
  })
})
