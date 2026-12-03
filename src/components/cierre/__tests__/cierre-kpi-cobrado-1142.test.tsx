// #1142 — «Cobrado hoy» no puede sumar dinero sin verificar.
//
// Caso canónico: corte del 2026-12-02. La tarjeta decía $952.700 «Cobrado hoy»
// incluyendo $164.000 de 6 Nequi pendientes, que la misma pantalla listaba más
// abajo como «Pagos por confirmar».
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CierreKpiGrid } from '@/components/cierre/cierre-kpi-grid'
import type { CierreData } from '@/app/(app)/cierre/cierre-client/types'

const base = (extra: Partial<CierreData> = {}): CierreData => ({
  numPedidos: 49,
  totalVentas: 810100,
  cobrado: 952700,
  cobroVentasHoy: 952700,
  cobroCartera: 0,
  cobroCarteraEfectivo: 0,
  cobroEfectivoHoy: 788700,
  cobroDigitalHoy: 164000,
  fiado: 48500,
  desgloseCobros: {
    total: 952700, efectivo: 788700, digital: 164000,
    ventasHoy: { total: 952700, porMetodo: { EFECTIVO: 788700, NEQUI: 164000 } },
    fiadosAnteriores: { total: 0, porMetodo: {} },
    abonos: { total: 0, totalEfectivo: 0, porMetodo: {} },
    cuadra: true,
  },
  ...extra,
} as unknown as CierreData)

describe('#1142 · «Cobrado hoy» muestra solo lo verificado', () => {
  it('con $164.000 sin confirmar, la tarjeta NO muestra $952.700 como cobrado', () => {
    render(<CierreKpiGrid data={base({
      cobroConfirmadoHoy: 788700,
      cobroPorConfirmarHoy: 164000,
    })} />)

    const tarjeta = screen.getByTestId('cierre-kpi-cobros')
    // Lo verificado es lo único que se presenta como cobrado.
    expect(tarjeta).toHaveTextContent('$ 788.700')
    // El total viejo (verificado + pendiente) no se afirma como cobrado.
    expect(tarjeta).not.toHaveTextContent('$ 952.700')
  })

  it('dice explícitamente cuánto está sin verificar, en su propia línea', () => {
    render(<CierreKpiGrid data={base({ cobroConfirmadoHoy: 788700, cobroPorConfirmarHoy: 164000 })} />)
    const pendiente = screen.getByTestId('cierre-kpi-por-confirmar')
    expect(pendiente).toHaveTextContent('$ 164.000')
    expect(pendiente).toHaveTextContent('sin verificar')
  })

  it('si todo está confirmado, no aparece la línea de pendientes', () => {
    render(<CierreKpiGrid data={base({ cobroConfirmadoHoy: 952700, cobroPorConfirmarHoy: 0 })} />)
    expect(screen.queryByTestId('cierre-kpi-por-confirmar')).toBeNull()
    expect(screen.getByTestId('cierre-kpi-cobros')).toHaveTextContent('$ 952.700')
  })

  it('un cierre guardado antes de #1142 conserva su cifra en vez de mostrar cero', () => {
    // Sin `cobroConfirmadoHoy` no hay desglose: no se puede inventar una
    // separación retroactiva, así que se mantiene lo guardado.
    render(<CierreKpiGrid data={base()} />)
    const tarjeta = screen.getByTestId('cierre-kpi-cobros')
    expect(tarjeta).toHaveTextContent('$ 952.700')
    expect(screen.queryByTestId('cierre-kpi-por-confirmar')).toBeNull()
  })
})
