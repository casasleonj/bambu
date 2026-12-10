import { describe, expect, it } from 'vitest'
import type { PrecioTier } from '../../types'
import {
  encontrarViolacionesPrecioMinimo,
  minimoDelTramo,
  type ItemParaMinimo,
} from '../precio-minimo.service'

// Tabla D5 (#1060): mínimo 2300 domicilio y 2100 punto, en el tramo 10+.
const tiers: Record<string, PrecioTier[]> = {
  PACA_AGUA: [
    { cantMin: 1, cantMax: 3, precio: 3000, canal: 'DOMICILIO', precioMinimo: 2300 },
    { cantMin: 1, cantMax: 3, precio: 2800, canal: 'PUNTO', precioMinimo: 2100 },
    { cantMin: 10, cantMax: null, precio: 2300, canal: 'AMBOS', precioMinimo: 2100 },
  ],
}

function item(p: Partial<ItemParaMinimo> & Pick<ItemParaMinimo, 'precio' | 'cantidad'>): ItemParaMinimo {
  return { codigo: 'PACA_AGUA', origen: 'volumen', ...p }
}

describe('minimoDelTramo', () => {
  it('usa el mínimo del canal del tramo', () => {
    expect(minimoDelTramo(tiers.PACA_AGUA, 2, 'DOMICILIO')).toBe(2300)
    expect(minimoDelTramo(tiers.PACA_AGUA, 2, 'PUNTO')).toBe(2100)
  })

  it('devuelve null si no hay tramo que cubra la cantidad', () => {
    expect(minimoDelTramo(tiers.PACA_AGUA, 0, 'PUNTO')).toBeNull()
  })

  it('devuelve null si el tramo no tiene mínimo', () => {
    const sinMinimo: PrecioTier[] = [{ cantMin: 1, cantMax: null, precio: 2500, canal: 'AMBOS' }]
    expect(minimoDelTramo(sinMinimo, 1, 'PUNTO')).toBeNull()
  })
})

describe('encontrarViolacionesPrecioMinimo', () => {
  it('bloquea un precio de tabla por debajo del mínimo a domicilio', () => {
    const v = encontrarViolacionesPrecioMinimo([item({ cantidad: 2, precio: 2200 })], 'DOMICILIO', tiers)
    expect(v).toEqual([{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2200, minimo: 2300, canal: 'DOMICILIO' }])
  })

  it('permite el precio exacto del mínimo', () => {
    expect(encontrarViolacionesPrecioMinimo([item({ cantidad: 2, precio: 2300 })], 'DOMICILIO', tiers)).toEqual([])
  })

  it('bloquea un precio manual por debajo del mínimo sin excepción de administrador', () => {
    const v = encontrarViolacionesPrecioMinimo(
      [item({ cantidad: 2, precio: 2000, origen: 'manual' })],
      'PUNTO',
      tiers,
    )
    expect(v).toHaveLength(1)
    expect(v[0]?.minimo).toBe(2100)
  })

  it('exime solo el precio manual válido cuando el administrador está autorizado', () => {
    const lineas = [
      item({ cantidad: 2, precio: 2000, origen: 'manual' }),
      item({ cantidad: 2, precio: 2000, origen: 'volumen' }),
      item({ cantidad: 2, precio: 0, origen: 'manual' }),
    ]
    const resultado = encontrarViolacionesPrecioMinimo(lineas, 'PUNTO', tiers, true)
    expect(resultado.map(v => v.precio)).toEqual([2000, 0])
    expect(encontrarViolacionesPrecioMinimo([lineas[0]], 'DOMICILIO', tiers, true)).toEqual([])
  })

  it('no bloquea un precio especial de cliente (negociado)', () => {
    expect(
      encontrarViolacionesPrecioMinimo([item({ cantidad: 2, precio: 1500, origen: 'cliente' })], 'DOMICILIO', tiers),
    ).toEqual([])
  })

  it('ignora líneas con cantidad 0', () => {
    expect(encontrarViolacionesPrecioMinimo([item({ cantidad: 0, precio: 0 })], 'DOMICILIO', tiers)).toEqual([])
  })

  it('no bloquea productos sin tramo en la tabla', () => {
    const v = encontrarViolacionesPrecioMinimo(
      [{ codigo: 'BOTELLON', cantidad: 1, precio: 100, origen: 'base' }],
      'PUNTO',
      tiers,
    )
    expect(v).toEqual([])
  })

  it('reporta solo las líneas por debajo del mínimo', () => {
    const v = encontrarViolacionesPrecioMinimo(
      [item({ cantidad: 2, precio: 2300 }), item({ cantidad: 2, precio: 2000, origen: 'manual' })],
      'DOMICILIO',
      tiers,
    )
    expect(v.map((x) => x.precio)).toEqual([2000])
  })
})
