// @tests #569 — cálculo puro del descuento de deudas con plan en días.
import { describe, it, expect } from 'vitest'
import { calcularDescuentoPlanDias, devengadoCentavos, exigibleCentavos, type DeudaPlanDias } from '../descuento-deuda-plan-dias'

const deuda = (over: Partial<DeudaPlanDias> = {}): DeudaPlanDias => ({
  id: 'd1', montoOriginalCentavos: 5_000_000, montoPendienteCentavos: 5_000_000, plazoDias: 3, diaInicio: '2026-12-05', createdAt: new Date('2026-12-05T15:00:00Z'), ...over,
})

describe('plan en días', () => {
  it('50.000 en 3 días: 16.667 · 16.667 · 16.666 (la última lleva el residuo) y suma exacta', () => {
    const d = deuda()
    expect([0, 1, 2].map((i) => devengadoCentavos(d, `2026-12-0${5 + i}`))).toEqual([1_666_700, 3_333_400, 5_000_000])
  })
  it('antes de nacer no devenga; después del plazo todo es exigible', () => {
    expect(devengadoCentavos(deuda(), '2026-12-04')).toBe(0)
    expect(devengadoCentavos(deuda(), '2027-01-30')).toBe(5_000_000)
  })
  it('un día = todo exigible el mismo día', () => {
    expect(exigibleCentavos(deuda({ plazoDias: 1 }), '2026-12-05')).toBe(5_000_000)
  })
  it('lo ya cobrado (abonos o descuentos) baja lo exigible; nunca excede el saldo', () => {
    const d = deuda({ montoPendienteCentavos: 4_000_000 })
    expect(exigibleCentavos(d, '2026-12-05')).toBe(666_700)
    expect(exigibleCentavos(deuda({ montoPendienteCentavos: 0 }), '2026-12-07')).toBe(0)
  })
})

describe('descuento por pago', () => {
  const base = { hoy: '2026-12-07' }
  it('tope = % autorizado del bruto; el resto queda vencido', () => {
    const r = calcularDescuentoPlanDias({ ...base, brutoCentavos: 8_000_000, porcentaje: 40, deudas: [deuda({ plazoDias: 1, diaInicio: '2026-12-07' })] })
    expect(r.descuentoCentavos).toBe(3_200_000)
    expect(r.exigibleCentavos).toBe(5_000_000)
    expect(r.vencidoSinCobrarCentavos).toBe(1_800_000)
  })
  it('sin autorización (0 %) no descuenta nada', () => {
    expect(calcularDescuentoPlanDias({ ...base, brutoCentavos: 8_000_000, porcentaje: 0, deudas: [deuda()] }).descuentoCentavos).toBe(0)
  })
  it('nunca pasa del 50 % aunque llegue un porcentaje mayor', () => {
    expect(calcularDescuentoPlanDias({ ...base, brutoCentavos: 1_000_000, porcentaje: 90, deudas: [deuda({ plazoDias: 1, diaInicio: '2026-12-07' })] }).descuentoCentavos).toBe(500_000)
  })
  it('varias deudas: FIFO y el tope es conjunto', () => {
    const a = deuda({ id: 'a', plazoDias: 1, diaInicio: '2026-12-01', montoOriginalCentavos: 1_000_000, montoPendienteCentavos: 1_000_000 })
    const b = deuda({ id: 'b', plazoDias: 1, diaInicio: '2026-12-02', createdAt: new Date('2026-12-02T10:00:00Z') })
    const r = calcularDescuentoPlanDias({ ...base, brutoCentavos: 4_000_000, porcentaje: 50, deudas: [b, a] })
    expect(r.deducciones).toEqual([{ deudaId: 'a', montoCentavos: 1_000_000 }, { deudaId: 'b', montoCentavos: 1_000_000 }])
  })
  it('bruto cero o negativo no descuenta', () => {
    expect(calcularDescuentoPlanDias({ ...base, brutoCentavos: 0, porcentaje: 40, deudas: [deuda()] }).descuentoCentavos).toBe(0)
  })
})
