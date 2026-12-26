import { describe, expect, it } from 'vitest'
import {
  calcularInventarioCalculado,
  consultaHipotetica,
  diferenciasPropiasPorTurno,
  horaDelConteo,
  leerNumeroConsulta,
} from '@/lib/inventario-calculado'

// #1029 HU-03-B (maquetas aprobadas 22-dic): el cierre usa el conteo del sellador menos lo que salió de la fábrica
// después de contar (más lo que volvió), nunca negativo; la consulta acepta negativos y dice si «cuadraría».
describe('calcularInventarioCalculado', () => {
  it('sin movimientos después del conteo devuelve el conteo', () => {
    expect(calcularInventarioCalculado({ conteo: 100, salidas: 0, entradas: 0 })).toEqual({ calculado: 100, valor: 100, negativoPor: 0 })
  })
  it('resta lo que salió y suma lo que volvió (ejemplo de embarques: 100 − 20 + 5 = 85)', () => {
    expect(calcularInventarioCalculado({ conteo: 100, salidas: 20, entradas: 5 })).toEqual({ calculado: 85, valor: 85, negativoPor: 0 })
  })
  it('un cálculo negativo queda en 0 y guarda cuánto faltó (5 − 8 → 0, faltó 3)', () => {
    expect(calcularInventarioCalculado({ conteo: 5, salidas: 8, entradas: 0 })).toEqual({ calculado: -3, valor: 0, negativoPor: 3 })
  })
  it('cero explícito es un conteo válido', () => {
    expect(calcularInventarioCalculado({ conteo: 0, salidas: 0, entradas: 0 })).toEqual({ calculado: 0, valor: 0, negativoPor: 0 })
  })
  it('rechaza cantidades no enteras o salidas negativas', () => {
    expect(() => calcularInventarioCalculado({ conteo: 1.5, salidas: 0, entradas: 0 })).toThrow()
    expect(() => calcularInventarioCalculado({ conteo: 10, salidas: -1, entradas: 0 })).toThrow()
    expect(() => calcularInventarioCalculado({ conteo: 10, salidas: 0, entradas: -1 })).toThrow()
  })
})

describe('diferenciasPropiasPorTurno', () => {
  it('cada turno muestra solo lo que pasó en su turno (mañana −3, tarde cuadró)', () => {
    expect(diferenciasPropiasPorTurno([-3, -3])).toEqual([-3, 0])
  })
  it('un turno que empeora suma su parte', () => {
    expect(diferenciasPropiasPorTurno([-3, -5, 0])).toEqual([-3, -2, 5])
  })
  it('sin turnos no hay diferencias', () => {
    expect(diferenciasPropiasPorTurno([])).toEqual([])
  })
})

describe('leerNumeroConsulta', () => {
  it('acepta enteros positivos, cero y negativos (guion o signo menos)', () => {
    expect(leerNumeroConsulta('90')).toBe(90)
    expect(leerNumeroConsulta('0')).toBe(0)
    expect(leerNumeroConsulta('-10')).toBe(-10)
    expect(leerNumeroConsulta('−10')).toBe(-10)
    expect(leerNumeroConsulta(' 7 ')).toBe(7)
  })
  it('vacío o texto a medio escribir no es un número (vacío no es cero)', () => {
    expect(leerNumeroConsulta('')).toBeNull()
    expect(leerNumeroConsulta('-')).toBeNull()
    expect(leerNumeroConsulta('1.5')).toBeNull()
    expect(leerNumeroConsulta('abc')).toBeNull()
    expect(leerNumeroConsulta(null)).toBeNull()
  })
})

describe('consultaHipotetica', () => {
  // Debería haber 90 con 400 producidas (maqueta 5).
  it('escribir lo que debería haber cuadraría y el producido queda igual al reportado', () => {
    expect(consultaHipotetica({ numero: 90, esperado: 90, producido: 400 })).toEqual({ producidoEstimado: 400, diferencia: 0, cuadraria: true })
  })
  it('sube y baja en vivo, también con negativos', () => {
    expect(consultaHipotetica({ numero: 95, esperado: 90, producido: 400 })).toEqual({ producidoEstimado: 405, diferencia: 5, cuadraria: false })
    expect(consultaHipotetica({ numero: 85, esperado: 90, producido: 400 })).toEqual({ producidoEstimado: 395, diferencia: -5, cuadraria: false })
    expect(consultaHipotetica({ numero: -10, esperado: 90, producido: 400 })).toEqual({ producidoEstimado: 300, diferencia: -100, cuadraria: false })
  })
  it('con debería haber negativo, escribir ese mismo negativo cuadraría', () => {
    expect(consultaHipotetica({ numero: -3, esperado: -3, producido: 400 })).toEqual({ producidoEstimado: 400, diferencia: 0, cuadraria: true })
  })
})

describe('horaDelConteo', () => {
  const inicio = new Date('2026-12-20T05:00:00.000Z') // 20-dic 00:00 Bogotá
  it('hoy: la hora de ahora', () => {
    const ahora = new Date('2026-12-20T15:00:00.000Z')
    expect(horaDelConteo(ahora, inicio)).toBe(ahora)
  })
  it('día anterior registrado tarde: el último instante de ese día', () => {
    expect(horaDelConteo(new Date('2026-12-22T15:00:00.000Z'), inicio).toISOString()).toBe('2026-12-21T04:59:59.999Z')
  })
})
