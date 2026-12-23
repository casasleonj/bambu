// @tests #1315 — regla de Ernei (22 dic): un faltante de producto que no se resuelve se cobra,
// por unidad, al precio por unidad más caro del producto, nunca al precio por volumen
// (antifraude: el repartidor puede vender caro y reportar barato).
import { describe, it, expect } from 'vitest'
import { precioUnitarioMasAlto } from '../pricing-algorithm.service'
import type { PrecioTier } from '../../types'

const cfg = (precioBase: number, sobreCostoDomicilio = 0, aplicaDomicilio = false) => ({ precioBase, sobreCostoDomicilio, aplicaDomicilio })

describe('precioUnitarioMasAlto (#1315)', () => {
  it('lista de producción hoy: Paca Agua 3.000 (1-3 a domicilio), no el de volumen', () => {
    const tiers: PrecioTier[] = [
      { cantMin: 4, cantMax: 9, precio: 2500, canal: 'AMBOS' },
      { cantMin: 10, cantMax: null, precio: 2300, canal: 'AMBOS' },
      { cantMin: 1, cantMax: 3, precio: 3000, canal: 'DOMICILIO' },
      { cantMin: 1, cantMax: 3, precio: 2800, canal: 'PUNTO' },
    ]
    expect(precioUnitarioMasAlto('PACA_AGUA', tiers, cfg(2800, 200, true))).toBe(3000)
  })

  it('Paca Hielo 2.500 con un solo tramo', () => {
    expect(precioUnitarioMasAlto('PACA_AGUA', [{ cantMin: 1, cantMax: null, precio: 2500, canal: 'AMBOS' }], cfg(2500, 200, true))).toBe(2500)
  })

  it('toma el precio de Punto si es el más alto (no solo 1 unidad a domicilio)', () => {
    const tiers: PrecioTier[] = [
      { cantMin: 1, cantMax: null, precio: 2000, canal: 'DOMICILIO' },
      { cantMin: 1, cantMax: null, precio: 2600, canal: 'PUNTO' },
    ]
    expect(precioUnitarioMasAlto('PACA_AGUA', tiers, cfg(0))).toBe(2600)
  })

  it('toma un tramo alto aunque no empiece en 1', () => {
    const tiers: PrecioTier[] = [
      { cantMin: 1, cantMax: 4, precio: 2000, canal: 'AMBOS' },
      { cantMin: 5, cantMax: null, precio: 2400, canal: 'AMBOS' },
    ]
    expect(precioUnitarioMasAlto('PACA_AGUA', tiers, cfg(0))).toBe(2400)
  })

  it('sin tramos: precio base más el recargo de domicilio', () => {
    expect(precioUnitarioMasAlto('PACA_AGUA', [], cfg(2800, 200, true))).toBe(3000)
  })

  it('el precio base solo cuenta donde ningún tramo cubre la cantidad', () => {
    // Botellón hoy: un tramo AMBOS 1+ a 7.500 tapa el base 7.500 + recargo 2.500.
    expect(precioUnitarioMasAlto('PACA_AGUA', [{ cantMin: 1, cantMax: null, precio: 7500, canal: 'AMBOS' }], cfg(7500, 2500, true))).toBe(7500)
    // Si hay un hueco (cantidades 4+ sin tramo), el base con recargo sí se puede cobrar.
    expect(precioUnitarioMasAlto('PACA_AGUA', [{ cantMin: 1, cantMax: 3, precio: 7500, canal: 'AMBOS' }], cfg(7500, 2500, true))).toBe(10000)
  })

  it('botellón con rangos «Solo Punto» 7.500 y «Solo Domicilio» 8.500: gana 8.500', () => {
    const tiers: PrecioTier[] = [
      { cantMin: 1, cantMax: null, precio: 7500, canal: 'PUNTO' },
      { cantMin: 1, cantMax: null, precio: 8500, canal: 'DOMICILIO' },
    ]
    expect(precioUnitarioMasAlto('BOTELLON', tiers, cfg(7500))).toBe(8500)
  })

  it('sin precio configurado devuelve 0', () => {
    expect(precioUnitarioMasAlto('PACA_AGUA', [], undefined)).toBe(0)
  })

  // Dependencia: #353 (PR 1313) agrega el recargo de recogida del botellón ($1.500). Ernei
  // confirmó (22 dic) que el botellón faltante se cobra a $10.000 (8.500 + recogida). Cuando
  // ese recargo exista en la lista, esta prueba se escribe y precioUnitarioMasAlto lo suma.
  it.todo('#353 botellón faltante incluye el recargo de recogida: «Solo Domicilio» 8.500 + 1.500 = 10.000')
})
