// #1143 — El bloque de origen del cobro no puede llamar «Ventas de hoy» a la
// cartera de entregas anteriores.
//
// Caso canónico: corte del 2026-12-02 (~20:34). El Dashboard identificaba 6 cobros
// anteriores en efectivo ($120.100) y 2 en Nequi pendiente ($61.000) = $181.100.
// El Cierre los metía bajo un único rótulo «Ventas de hoy».
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import CierreDesgloseCobros from '@/components/cierre/cierre-desglose-cobros'
import type { CierreData } from '@/app/(app)/cierre/cierre-client/types'

const parte = (efectivo: number, digital = 0, porMetodo: Record<string, number> = {}) =>
  ({ efectivo, digital, total: efectivo + digital, porMetodo })

const datos = (d: Record<string, unknown>): CierreData => ({
  desgloseCobros: {
    total: 952700, efectivo: 788700, digital: 164000,
    esperado: 952700, diferencia: 0, cuadra: true,
    abonos: { ...parte(0), independientes: 0, ajustes: 0 },
    ...d,
  },
} as unknown as CierreData)

describe('#1143 · el origen del cobro se rotula por lo que es', () => {
  it('un cobro de entrega anterior NO aparece como «Ventas de hoy»', () => {
    render(<CierreDesgloseCobros data={datos({
      ventasHoy: parte(668600, 103000, { NEQUI: 103000 }),
      fiadosAnteriores: parte(120100, 61000, { NEQUI: 61000 }),
    })} />)

    const efectivo = screen.getByTestId('cierre-cobro-efectivo')
    // Los $120.100 de entregas anteriores no pueden estar bajo «Ventas de hoy».
    expect(efectivo).toHaveTextContent('Cobros de entregas anteriores')
    expect(efectivo).toHaveTextContent('$ 120.100')
    // Ni el rótulo viejo ni el ambiguo.
    expect(efectivo).not.toHaveTextContent('Fiados anteriores cobrados')
  })

  it('separa lo vendido hoy de lo cobrado de días anteriores en la misma tarjeta', () => {
    render(<CierreDesgloseCobros data={datos({
      ventasHoy: parte(668600, 103000, { NEQUI: 103000 }),
      fiadosAnteriores: parte(120100, 61000, { NEQUI: 61000 }),
    })} />)

    const efectivo = screen.getByTestId('cierre-cobro-efectivo')
    expect(efectivo).toHaveTextContent('Vendido y entregado hoy')
    expect(efectivo).toHaveTextContent('$ 668.600')
    expect(efectivo).toHaveTextContent('$ 120.100')
    // Y la suma sigue cuadrando: 668.600 + 120.100 = 788.700
    expect(efectivo).toHaveTextContent('$ 788.700')
  })

  it('lo digital también se separa: el Nequi de días anteriores no es venta de hoy', () => {
    render(<CierreDesgloseCobros data={datos({
      ventasHoy: parte(668600, 103000, { NEQUI: 103000 }),
      fiadosAnteriores: parte(120100, 61000, { NEQUI: 61000 }),
    })} />)

    const digital = screen.getByTestId('cierre-cobro-digital')
    expect(digital).toHaveTextContent('Cobros de entregas anteriores')
    expect(digital).toHaveTextContent('$ 61.000')
    expect(digital).toHaveTextContent('$ 103.000')
  })

  it('el rótulo nuevo dice que es lo vendido y entregado hoy, no todo el dinero', () => {
    render(<CierreDesgloseCobros data={datos({
      ventasHoy: parte(788700), fiadosAnteriores: parte(0),
    })} />)
    const efectivo = screen.getByTestId('cierre-cobro-efectivo')
    // «Vendido y entregado hoy» acota las dos cosas: vendido Y entregado, hoy.
    expect(efectivo).toHaveTextContent('Vendido y entregado hoy')
    // El rótulo viejo afirmaba más de lo que el dato sostiene.
    expect(efectivo).not.toHaveTextContent('Ventas de hoy')
  })
})
