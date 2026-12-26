// @tests #353 — tres precios del botellón: en punto, domicilio desde la planta y domicilio con recogida.
import { describe, it, expect } from 'vitest'
import {
  resolverPreciosPedido,
  resolverPrecioUnitario,
  precioUnitarioMasAlto,
  type ProductoConfig,
} from '../pricing-algorithm.service'
import type { PrecioTier } from '../../types'

const TIERS: PrecioTier[] = [
  { cantMin: 1, cantMax: null, precio: 7_500, canal: 'PUNTO', precioMinimo: 7_500 },
  { cantMin: 1, cantMax: null, precio: 8_500, canal: 'DOMICILIO', precioMinimo: 8_500 },
]
const BOTELLON: ProductoConfig = { aplicaDomicilio: true, sobreCostoDomicilio: 2_500, precioBase: 7_500, precioRecogidaDomicilio: 10_000 }

function precio(canal: 'PUNTO' | 'DOMICILIO', recogerBotellon: boolean, extra: { precioManual?: number; cfg?: ProductoConfig; overrides?: Record<string, number> | null } = {}) {
  const [r] = resolverPreciosPedido({
    items: [{ codigo: 'BOTELLON', cantidad: 2, precioManual: extra.precioManual }],
    canal,
    clienteOverrides: extra.overrides ?? null,
    tiersByCode: { BOTELLON: TIERS },
    productosByCode: { BOTELLON: extra.cfg ?? BOTELLON },
    recogerBotellon,
  })
  return r
}

describe('precio del botellón según de dónde viene (#353)', () => {
  it('en punto 7.500, domicilio desde la planta 8.500 y domicilio con recogida 10.000', () => {
    expect(precio('PUNTO', false)).toMatchObject({ precio: 7_500, origen: 'volumen', subtotal: 15_000 })
    expect(precio('DOMICILIO', false)).toMatchObject({ precio: 8_500, origen: 'volumen' })
    expect(precio('DOMICILIO', true)).toMatchObject({ precio: 10_000, origen: 'recogida', subtotal: 20_000 })
  })

  it('la recogida no aplica en punto', () => {
    expect(precio('PUNTO', true)).toMatchObject({ precio: 7_500, origen: 'volumen' })
  })

  it('la recogida no toca otros productos del mismo pedido', () => {
    const r = resolverPreciosPedido({
      items: [{ codigo: 'PACA_AGUA', cantidad: 1 }, { codigo: 'BOTELLON', cantidad: 1 }],
      canal: 'DOMICILIO',
      clienteOverrides: null,
      tiersByCode: { BOTELLON: TIERS, PACA_AGUA: [{ cantMin: 1, cantMax: null, precio: 3_000 }] },
      productosByCode: { BOTELLON, PACA_AGUA: { aplicaDomicilio: true, sobreCostoDomicilio: 0, precioBase: 3_000, precioRecogidaDomicilio: null } },
      recogerBotellon: true,
    })
    expect(r.find((i) => i.producto === 'PACA_AGUA')).toMatchObject({ precio: 3_000, origen: 'volumen' })
    expect(r.find((i) => i.producto === 'BOTELLON')).toMatchObject({ precio: 10_000, origen: 'recogida' })
  })

  it('un precio escrito a mano o el precio especial del cliente siguen mandando', () => {
    expect(precio('DOMICILIO', true, { precioManual: 9_000 })).toMatchObject({ precio: 9_000, origen: 'manual' })
    expect(precio('DOMICILIO', true, { overrides: { DOMICILIO: { BOTELLON: 9_500 } } as unknown as Record<string, number> }))
      .toMatchObject({ precio: 9_500, origen: 'cliente' })
  })

  it('sin precio con recogida configurado no inventa uno: queda el de domicilio', () => {
    expect(precio('DOMICILIO', true, { cfg: { ...BOTELLON, precioRecogidaDomicilio: null } })).toMatchObject({ precio: 8_500, origen: 'volumen' })
  })

  it('el precio de una línea (pantalla del pedido) sigue la misma regla', () => {
    expect(resolverPrecioUnitario('BOTELLON', 1, 'DOMICILIO', null, undefined, TIERS, BOTELLON, true)).toEqual({ precio: 10_000, origen: 'recogida' })
    expect(resolverPrecioUnitario('BOTELLON', 1, 'DOMICILIO', null, undefined, TIERS, BOTELLON, false)).toEqual({ precio: 8_500, origen: 'volumen' })
    expect(resolverPrecioUnitario('BOTELLON', 1, 'PUNTO', null, undefined, TIERS, BOTELLON, true)).toEqual({ precio: 7_500, origen: 'volumen' })
  })
})

describe('precio unitario más alto de un producto (#353, para el faltante de #1315)', () => {
  it('el botellón con recogida configurada vale 10.000', () => {
    expect(precioUnitarioMasAlto('BOTELLON', TIERS, BOTELLON)).toBe(10_000)
  })
  it('sin recogida toma el rango más caro de cualquier canal', () => {
    expect(precioUnitarioMasAlto('BOTELLON', TIERS, { ...BOTELLON, precioRecogidaDomicilio: null })).toBe(8_500)
  })
  it('sin rangos usa el precio base más el recargo de domicilio', () => {
    expect(precioUnitarioMasAlto('PACA_AGUA', [], { aplicaDomicilio: true, sobreCostoDomicilio: 500, precioBase: 2_500, precioRecogidaDomicilio: null })).toBe(3_000)
    expect(precioUnitarioMasAlto('PACA_AGUA', [], { aplicaDomicilio: false, sobreCostoDomicilio: 500, precioBase: 2_500, precioRecogidaDomicilio: null })).toBe(2_500)
  })
  it('sin datos devuelve 0', () => {
    expect(precioUnitarioMasAlto('PACA_AGUA', [], undefined)).toBe(0)
  })
})
