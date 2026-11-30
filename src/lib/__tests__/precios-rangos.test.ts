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

import { huecosParaMostrar, textoHuecos, vistaPorCanal } from '@/lib/precios-rangos'

describe('huecosParaMostrar / textoHuecos', () => {
  it('sin rangos por canal conserva el aviso de siempre: solo huecos entre rangos', () => {
    expect(huecosParaMostrar([r('AMBOS', 1, 4), r('AMBOS', 5, 9)])).toEqual([])
    expect(textoHuecos(huecosParaMostrar([r('AMBOS', 1, 3), r('AMBOS', 6, 9)]))).toBe('4-5')
  })
  it('con rangos por canal avisa también el final abierto, por canal', () => {
    const t = textoHuecos(huecosParaMostrar([r('PUNTO', 1, 3), r('DOMICILIO', 1, 3), r('AMBOS', 4, 9)]))
    expect(t).toBe('10+')
  })
  it('si un canal queda con hueco y el otro no, nombra el canal', () => {
    expect(textoHuecos(huecosParaMostrar(MATRIZ.filter((x) => x.id !== 'b')))).toBe('Domicilio: 1-3')
  })
})

describe('vistaPorCanal', () => {
  const p = (x: RangoPrecio, precio: number) => ({ ...x, precio })
  it('reproduce la matriz de #1060', () => {
    expect(vistaPorCanal([p(MATRIZ[0], 2800), p(MATRIZ[1], 3000), p(MATRIZ[2], 2500), p(MATRIZ[3], 2300)])).toEqual([
      { desde: 1, hasta: 3, punto: 2800, domicilio: 3000 },
      { desde: 4, hasta: 9, punto: 2500, domicilio: 2500 },
      { desde: 10, hasta: null, punto: 2300, domicilio: 2300 },
    ])
  })
  it('un canal sin rango en un tramo queda en null', () => {
    expect(vistaPorCanal([p(MATRIZ[0], 2800)])[0]).toEqual({ desde: 1, hasta: 3, punto: 2800, domicilio: null })
  })
})

import { tramosDelCanal } from '@/lib/precios-rangos'
describe('tramosDelCanal', () => {
  const filas = [{ cantMin: 1, canal: 'PUNTO' }, { cantMin: 1, canal: 'DOMICILIO' }, { cantMin: 4, canal: 'AMBOS' }, { cantMin: 10 }]
  it('deja los del canal y los AMBOS (y los datos sin canal)', () => {
    expect(tramosDelCanal(filas, 'PUNTO').map((f) => f.cantMin)).toEqual([1, 4, 10])
    expect(tramosDelCanal(filas, 'DOMICILIO').map((f) => f.cantMin)).toEqual([1, 4, 10])
  })
  it('sin canal válido no filtra y sin datos devuelve []', () => {
    expect(tramosDelCanal(filas, undefined)).toHaveLength(4)
    expect(tramosDelCanal(undefined, 'PUNTO')).toEqual([])
  })
})
