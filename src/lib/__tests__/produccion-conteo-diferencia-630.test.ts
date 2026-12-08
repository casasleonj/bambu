// @tests #630 F4A — «sin dato» ≠ 0 en el cuadre físico.
import { describe, it, expect } from 'vitest'
import { diferenciaFisica } from '@/lib/produccion-conteo'

describe('diferenciaFisica (#630 F4A)', () => {
  it('con conteo: esperado − físico − pérdidas', () => {
    expect(diferenciaFisica(100, 97, 2)).toBe(1)
    expect(diferenciaFisica(100, 100, 0)).toBe(0)
  })
  it('un 0 real SÍ es un conteo: esperado 40 con físico 0 es diferencia 40', () => {
    expect(diferenciaFisica(40, 0, 0)).toBe(40)
  })
  it('sin dato (null/undefined) no inventa diferencia', () => {
    expect(diferenciaFisica(40, null, 0)).toBe(0)
    expect(diferenciaFisica(40, undefined, 5)).toBe(0)
  })
})
