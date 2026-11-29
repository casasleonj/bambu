// @tests #1056 — reglas puras de rangos de precio por canal
import { describe, it, expect } from 'vitest'
import { buscarCruce, etiquetaRango, huecosPorCanal, rangosSeCruzan, type RangoPrecio } from '@/lib/precios-rangos'

const r = (canal: RangoPrecio['canal'], cantMin: number, cantMax: number | null, id?: string): RangoPrecio => ({ id, canal, cantMin, cantMax })
const MATRIZ = [r('PUNTO', 1, 3, 'a'), r('DOMICILIO', 1, 3, 'b'), r('AMBOS', 4, 9, 'c'), r('AMBOS', 10, null, 'd')]

describe('rangosSeCruzan', () => {
  it('Punto y Domicilio con las mismas cantidades NO se cruzan', () => {
    expect(rangosSeCruzan(r('PUNTO', 1, 3), r('DOMICILIO', 1, 3))).toBe(false)
  })
  it('AMBOS se cruza con cualquier canal que comparta cantidades', () => {
    expect(rangosSeCruzan(r('AMBOS', 3, 5), r('PUNTO', 1, 3))).toBe(true)
    expect(rangosSeCruzan(r('AMBOS', 4, 9), r('DOMICILIO', 1, 3))).toBe(false)
  })
  it('límites contiguos no se cruzan; compartir una unidad sí', () => {
    expect(rangosSeCruzan(r('AMBOS', 1, 3), r('AMBOS', 4, 9))).toBe(false)
    expect(rangosSeCruzan(r('AMBOS', 1, 4), r('AMBOS', 4, 9))).toBe(true)
  })
  it('un rango sin límite superior cubre todo lo posterior', () => {
    expect(rangosSeCruzan(r('AMBOS', 10, null), r('AMBOS', 500, 600))).toBe(true)
    expect(rangosSeCruzan(r('AMBOS', 10, null), r('AMBOS', 1, 9))).toBe(false)
  })
})

describe('buscarCruce', () => {
  it('la matriz de #1060 es válida: ningún rango cruza a otro', () => {
    for (const x of MATRIZ) expect(buscarCruce(x, MATRIZ, x.id)).toBeNull()
  })
  it('detecta el ejemplo de la maqueta: 3–5 Punto cruza con 1–3 Punto y 4–9 Ambos', () => {
    expect(buscarCruce(r('PUNTO', 3, 5), MATRIZ)?.id).toBe('a')
    expect(buscarCruce(r('PUNTO', 4, 5), MATRIZ)?.id).toBe('c')
  })
  it('al reactivar una fila se ignora a sí misma', () => {
    expect(buscarCruce(r('PUNTO', 1, 3, 'a'), MATRIZ, 'a')).toBeNull()
  })
})

describe('huecosPorCanal', () => {
  it('la matriz completa no tiene huecos', () => expect(huecosPorCanal(MATRIZ)).toEqual([]))
  it('sin rangos no hay huecos (se usa el precio base)', () => expect(huecosPorCanal([])).toEqual([]))
  it('desactivar 1–3 Domicilio deja a Domicilio sin precio de rango en 1–3', () => {
    expect(huecosPorCanal(MATRIZ.filter((x) => x.id !== 'b'))).toEqual([{ canal: 'DOMICILIO', desde: 1, hasta: 3 }])
  })
  it('detecta hueco intermedio y final', () => {
    expect(huecosPorCanal([r('AMBOS', 1, 3), r('AMBOS', 6, 9)])).toEqual([
      { canal: 'PUNTO', desde: 4, hasta: 5 }, { canal: 'PUNTO', desde: 10, hasta: null },
      { canal: 'DOMICILIO', desde: 4, hasta: 5 }, { canal: 'DOMICILIO', desde: 10, hasta: null },
    ])
  })
  it('un hueco inicial (el primer rango no empieza en 1)', () => {
    expect(huecosPorCanal([r('AMBOS', 5, null)])).toEqual([
      { canal: 'PUNTO', desde: 1, hasta: 4 }, { canal: 'DOMICILIO', desde: 1, hasta: 4 },
    ])
  })
})

describe('etiquetaRango', () => {
  it('muestra el canal solo si no es AMBOS', () => {
    expect(etiquetaRango(r('AMBOS', 4, 9))).toBe('4-9')
    expect(etiquetaRango(r('AMBOS', 10, null))).toBe('10+')
    expect(etiquetaRango(r('DOMICILIO', 1, 3))).toBe('1-3 Domicilio')
  })
})
