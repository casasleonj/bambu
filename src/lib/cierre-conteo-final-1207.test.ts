// @tests #1207 — con producción, sin conteo final de agua o hielo el día no se cierra; nunca se guarda 0 en su lugar.
import { describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import {
  ConteoFinalFaltanteError,
  exigeConteoFinalAlCerrar,
  exigirConteoFinalReportado,
  productosSinConteoFinal,
} from './cierre-produccion-requerida'

const HOY = '2026-03-14'

describe('productosSinConteoFinal (#1207)', () => {
  it('detecta agua o hielo sin conteo; 0 es un conteo válido', () => {
    expect(productosSinConteoFinal([
      { producto: 'PACA_AGUA', stockFinFisico: null },
      { producto: 'PACA_HIELO', stockFinFisico: 0 },
      { producto: 'BOTELLON', stockFinFisico: null },
    ])).toEqual(['PACA_AGUA'])
    expect(productosSinConteoFinal([
      { producto: 'PACA_AGUA', stockFinFisico: 12 },
      { producto: 'PACA_HIELO', stockFinFisico: 0 },
    ])).toEqual([])
  })
  it('un producto sin fila cuenta como sin conteo', () => {
    expect(productosSinConteoFinal([{ producto: 'PACA_AGUA', stockFinFisico: 5 }])).toEqual(['PACA_HIELO'])
  })
})

describe('exigeConteoFinalAlCerrar (#1207)', () => {
  it('bloquea un día reciente con producción y sin conteo final', () => {
    expect(exigeConteoFinalAlCerrar({ fecha: HOY, hoy: HOY, hayProduccion: true, faltaConteoFinal: true })).toBe(true)
  })
  it('no bloquea sin producción (eso lo decide «Ese día no se produjo») ni con el conteo completo', () => {
    expect(exigeConteoFinalAlCerrar({ fecha: HOY, hoy: HOY, hayProduccion: false, faltaConteoFinal: true })).toBe(false)
    expect(exigeConteoFinalAlCerrar({ fecha: HOY, hoy: HOY, hayProduccion: true, faltaConteoFinal: false })).toBe(false)
  })
  it('no bloquea un día de más de 30 días: allí la producción no se puede corregir', () => {
    expect(exigeConteoFinalAlCerrar({ fecha: '2026-02-11', hoy: HOY, hayProduccion: true, faltaConteoFinal: true })).toBe(false)
  })
})

describe('exigirConteoFinalReportado (servidor, #1207)', () => {
  type Item = { producto: string; stockFinFisico: number | null }
  const txCon = (ultima: { items: Item[] } | null) =>
    ({ produccion: { findFirst: vi.fn(async () => ultima) } }) as unknown as Prisma.TransactionClient

  it('lanza CONTEO_FINAL_FALTANTE si la última producción del día no trae conteo de agua o hielo', async () => {
    const tx = txCon({ items: [{ producto: 'PACA_AGUA', stockFinFisico: 40 }, { producto: 'PACA_HIELO', stockFinFisico: null }] })
    const error = await exigirConteoFinalReportado(tx, { fecha: HOY, hoy: HOY }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ConteoFinalFaltanteError)
    expect((error as ConteoFinalFaltanteError).productos).toEqual(['PACA_HIELO'])
    expect(tx.produccion.findFirst).toHaveBeenCalledWith({
      where: { fecha: { gte: new Date('2026-03-14T05:00:00Z'), lt: new Date('2026-03-15T05:00:00Z') } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { items: { select: { producto: true, stockFinFisico: true } } },
    })
  })
  it('deja pasar con el conteo completo (incluido 0)', async () => {
    const tx = txCon({ items: [{ producto: 'PACA_AGUA', stockFinFisico: 0 }, { producto: 'PACA_HIELO', stockFinFisico: 3 }] })
    await expect(exigirConteoFinalReportado(tx, { fecha: HOY, hoy: HOY })).resolves.toBeUndefined()
  })
  it('deja pasar un día sin producción (lo decide la regla de producción faltante)', async () => {
    await expect(exigirConteoFinalReportado(txCon(null), { fecha: HOY, hoy: HOY })).resolves.toBeUndefined()
  })
  it('no consulta un día fuera de la ventana de 30 días', async () => {
    const tx = txCon({ items: [] })
    await expect(exigirConteoFinalReportado(tx, { fecha: '2026-02-11', hoy: HOY })).resolves.toBeUndefined()
    expect(tx.produccion.findFirst).not.toHaveBeenCalled()
  })
})
