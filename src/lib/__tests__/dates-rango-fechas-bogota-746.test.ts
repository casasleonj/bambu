// @tests #746 — rangoFechasBogota: filtro desde/hasta semiabierto en Bogotá.
import { describe, expect, it } from 'vitest'
import { rangoFechasBogota, buildDateRangeFilter } from '@/lib/dates'

describe('#746 rangoFechasBogota', () => {
  it('desde y hasta: [00:00 de desde, 00:00 del día siguiente a hasta) en Bogotá (UTC-5)', () => {
    expect(rangoFechasBogota('2026-11-20', '2026-11-21')).toEqual({
      gte: new Date('2026-11-20T05:00:00.000Z'),
      lt: new Date('2026-11-22T05:00:00.000Z'),
    })
  })
  it('un día cubre 24 horas exactas; cambia de año', () => {
    const r = rangoFechasBogota('2026-12-31', '2026-12-31')!
    expect(r.lt!.getTime() - r.gte!.getTime()).toBe(86_400_000)
    expect(r.lt!.toISOString()).toBe('2027-01-01T05:00:00.000Z')
  })
  it('febrero bisiesto', () => {
    expect(rangoFechasBogota(null, '2028-02-29')).toEqual({ lt: new Date('2028-03-01T05:00:00.000Z') })
  })
  it('rangos parciales y entradas inválidas, igual que buildDateRangeFilter', () => {
    expect(rangoFechasBogota('2026-11-20', null)).toEqual({ gte: new Date('2026-11-20T05:00:00.000Z') })
    expect(rangoFechasBogota(null, null)).toBeUndefined()
    expect(rangoFechasBogota('', '  ')).toBeUndefined()
    expect(rangoFechasBogota('2026-02-30', 'x')).toBeUndefined()
    expect(rangoFechasBogota(' 2026-11-20 ', null)).toEqual({ gte: new Date('2026-11-20T05:00:00.000Z') })
    for (const [d, h] of [['2026-11-20', null], [null, null], ['2026-02-30', 'x'], ['', '2026-11-21']] as const) {
      expect(rangoFechasBogota(d, h) === undefined).toBe(buildDateRangeFilter(d, h) === undefined)
    }
  })
  it('el inicio coincide con buildDateRangeFilter; el fin es 1 ms después de su fin inclusivo', () => {
    const viejo = buildDateRangeFilter('2026-11-20', '2026-11-20')!
    const nuevo = rangoFechasBogota('2026-11-20', '2026-11-20')!
    expect(nuevo.gte).toEqual(viejo.gte)
    expect(nuevo.lt!.getTime() - viejo.lte!.getTime()).toBe(1)
  })
})
