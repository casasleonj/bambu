// @tests #630 F4A — filtros del historial de producción (GET /api/produccion): desde/hasta/trabajadorId/turno.
import { describe, it, expect } from 'vitest'
import { construirFiltroProduccion, MAX_DIAS_HISTORIAL_PRODUCCION } from '@/lib/produccion-filtros'

const q = (o: Record<string, string>) => new URLSearchParams(o)
const hoy = '2026-12-08'

describe('construirFiltroProduccion (#630 F4A)', () => {
  it('sin parámetros: solo hoy (contrato actual)', () => {
    const r = construirFiltroProduccion(q({}), hoy)
    expect(r.ok && r.where.fecha).toEqual({ gte: new Date('2026-12-08T00:00:00-05:00'), lte: new Date('2026-12-08T23:59:59.999-05:00') })
  })

  it('`fecha` sola: ese día (contrato actual)', () => {
    const r = construirFiltroProduccion(q({ fecha: '2026-12-05' }), hoy)
    expect(r.ok && r.where.fecha).toEqual({ gte: new Date('2026-12-05T00:00:00-05:00'), lte: new Date('2026-12-05T23:59:59.999-05:00') })
  })

  it('desde/hasta: rango inclusivo de días Bogotá', () => {
    const r = construirFiltroProduccion(q({ desde: '2026-12-01', hasta: '2026-12-07' }), hoy)
    expect(r.ok && r.where.fecha).toEqual({ gte: new Date('2026-12-01T00:00:00-05:00'), lte: new Date('2026-12-07T23:59:59.999-05:00') })
  })

  it('solo `desde`: hasta hoy; solo `hasta`: un día', () => {
    const a = construirFiltroProduccion(q({ desde: '2026-12-03' }), hoy)
    expect(a.ok && a.where.fecha?.lte).toEqual(new Date('2026-12-08T23:59:59.999-05:00'))
    const b = construirFiltroProduccion(q({ hasta: '2026-12-03' }), hoy)
    expect(b.ok && b.where.fecha?.gte).toEqual(new Date('2026-12-03T00:00:00-05:00'))
  })

  it('filtra por sellador y turno válidos', () => {
    const r = construirFiltroProduccion(q({ trabajadorId: 'abc', turno: 'TARDE' }), hoy)
    expect(r.ok && r.where.trabajadorId).toBe('abc')
    expect(r.ok && r.where.turno).toBe('TARDE')
  })

  it('rechaza fechas inválidas, rango invertido, turno desconocido y rangos demasiado largos', () => {
    expect(construirFiltroProduccion(q({ desde: '2026-13-01' }), hoy).ok).toBe(false)
    expect(construirFiltroProduccion(q({ desde: '2026-12-07', hasta: '2026-12-01' }), hoy).ok).toBe(false)
    expect(construirFiltroProduccion(q({ turno: 'MADRUGADA' }), hoy).ok).toBe(false)
    expect(construirFiltroProduccion(q({ desde: '2026-01-01', hasta: '2026-12-31' }), hoy).ok).toBe(false)
    expect(MAX_DIAS_HISTORIAL_PRODUCCION).toBeGreaterThanOrEqual(31)
  })

  it('`fecha` junto con desde/hasta es ambiguo y se rechaza', () => {
    expect(construirFiltroProduccion(q({ fecha: '2026-12-05', desde: '2026-12-01' }), hoy).ok).toBe(false)
  })
})
