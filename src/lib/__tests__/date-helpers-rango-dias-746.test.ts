// @tests #746 — rango de días Bogotá semiabierto para filtros desde/hasta.
import { describe, expect, it } from 'vitest'
import { rangoDiasBogota } from '@/lib/date-helpers'

describe('#746 rangoDiasBogota', () => {
  it('va del inicio del primer día al inicio del día siguiente al último (Bogotá, UTC-5)', () => {
    const r = rangoDiasBogota('2026-11-20', '2026-11-21')
    expect(r.gte.toISOString()).toBe('2026-11-20T05:00:00.000Z')
    expect(r.lt.toISOString()).toBe('2026-11-22T05:00:00.000Z')
  })
  it('un solo día cubre exactamente 24 horas', () => {
    const r = rangoDiasBogota('2026-12-31', '2026-12-31')
    expect(r.lt.getTime() - r.gte.getTime()).toBe(86_400_000)
    expect(r.lt.toISOString()).toBe('2027-01-01T05:00:00.000Z')
  })
  it('cambio de mes y año bisiesto', () => {
    expect(rangoDiasBogota('2028-02-28', '2028-02-29').lt.toISOString()).toBe('2028-03-01T05:00:00.000Z')
  })
})
