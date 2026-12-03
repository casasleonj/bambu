// @tests #1060 D10 — fases del cobro semanal de fiados vencidos (lógica pura).
import { describe, it, expect } from 'vitest'
import {
  diasDesdeVencimiento, faseCobro, renovarPromesa, esMotivoTrasladoValido, DIA_MS,
} from '../cobro-semanal-d10'

const VENC = new Date('2026-11-24T12:00:00Z')
const dia = (n: number) => new Date(VENC.getTime() + n * DIA_MS)

describe('faseCobro', () => {
  it('antes del vencimiento o en el mismo instante: VIGENTE', () => {
    expect(faseCobro(VENC, new Date(VENC.getTime() - 1))).toBe('VIGENTE')
    expect(faseCobro(VENC, VENC)).toBe('VIGENTE')
  })
  it('vencida pero antes del día 7: VENCIDA', () => {
    expect(faseCobro(VENC, dia(0.5))).toBe('VENCIDA')
    expect(faseCobro(VENC, dia(6.9))).toBe('VENCIDA')
  })
  it('día 7 en adelante: TAREA_COBRO', () => {
    expect(faseCobro(VENC, dia(7))).toBe('TAREA_COBRO')
    expect(faseCobro(VENC, dia(13.9))).toBe('TAREA_COBRO')
  })
  it('día 14 en adelante: ESCALAR_DUENOS', () => {
    expect(faseCobro(VENC, dia(14))).toBe('ESCALAR_DUENOS')
    expect(faseCobro(VENC, dia(60))).toBe('ESCALAR_DUENOS')
  })
})

describe('diasDesdeVencimiento', () => {
  it('cuenta días completos y no negativos', () => {
    expect(diasDesdeVencimiento(VENC, new Date(VENC.getTime() - 5 * DIA_MS))).toBe(0)
    expect(diasDesdeVencimiento(VENC, dia(7.99))).toBe(7)
  })
})

describe('renovarPromesa', () => {
  const ahora = dia(2)
  it('acepta una fecha futura dentro de 7 días del vencimiento vigente', () => {
    const r = renovarPromesa(VENC, dia(7), 0, ahora)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.nuevoVencimiento.getTime()).toBe(dia(7).getTime())
  })
  it('rechaza una segunda renovación', () => {
    expect(renovarPromesa(VENC, dia(5), 1, ahora)).toEqual({ ok: false, motivo: 'LIMITE_RENOVACIONES' })
  })
  it('rechaza una fecha que no es futura', () => {
    expect(renovarPromesa(VENC, dia(1), 0, ahora)).toEqual({ ok: false, motivo: 'FECHA_NO_FUTURA' })
  })
  it('rechaza más de 7 días después del vencimiento vigente', () => {
    expect(renovarPromesa(VENC, dia(7.5), 0, ahora)).toEqual({ ok: false, motivo: 'EXCEDE_7_DIAS' })
  })
})

describe('esMotivoTrasladoValido', () => {
  it('solo acepta los motivos categorizados', () => {
    expect(esMotivoTrasladoValido('NO_COBRO_REPARTIDOR')).toBe(true)
    expect(esMotivoTrasladoValido('NO_AVISO_ADMINISTRACION')).toBe(true)
    expect(esMotivoTrasladoValido('OTRO')).toBe(true)
    expect(esMotivoTrasladoValido('me lo quedo')).toBe(false)
  })
})
