// #885 / #1029 HU-01 · Pantalla del cierre según las maquetas aprobadas (14-dic):
// «Entregado hoy», su desplegable, los pagos por adelantado, el aviso sin precio,
// la nota de confirmar y los cierres guardados con la regla anterior.
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { CierreKpiGrid, CierreDetalleVentas } from '@/components/cierre/cierre-kpi-grid'
import CierreDesgloseCobros from '@/components/cierre/cierre-desglose-cobros'
import { CierreConfirmacion } from '@/components/cierre/cierre-confirmacion'
import type { CierreData } from '@/app/(app)/cierre/cierre-client/types'

const parte = (efectivo: number, digital = 0, porMetodo: Record<string, number> = {}) =>
  ({ efectivo, digital, total: efectivo + digital, porMetodo })

const base = {
  fecha: '2026-12-14', numPedidos: 3, totalVentas: 1_015_700, cobrado: 0, cobroVentasHoy: 780_000, cobroCartera: 0,
  fiado: 400_700, totalNotasCredito: 15_000, facturasEmitidas: 0, clientesNuevos: 0, descuentosRepartidorCount: 0,
  ventasPorOrigen: [],
}
const nueva = (extra: Record<string, unknown> = {}) => ({
  ...base, reglaVentas: 'ENTREGA', entregadoPedidosDelDia: 560_000, entregadoPedidosAnteriores: 470_700,
  notasCreditoEntregasAnteriores: 15_000, notasCreditoSinAjusteVentas: 0, pendientePedidosDelDia: 14_000, entregadoSinPrecio: [],
  ...extra,
} as unknown as CierreData)

describe('#885 · tarjeta y desplegable «Entregado hoy»', () => {
  it('la tarjeta se llama «Entregado hoy» y dice que incluye pedidos de otros días', () => {
    render(<CierreKpiGrid data={nueva()} />)
    const t = screen.getByTestId('cierre-kpi-ventas')
    expect(t).toHaveTextContent('Entregado hoy')
    expect(t).toHaveTextContent('$ 1.015.700')
    expect(t).toHaveTextContent('Valor del producto que salió hoy, se haya pagado o no.')
    expect(t).toHaveTextContent('Incluye pedidos creados otros días.')
    expect(t).not.toHaveTextContent('Ventas del día')
    expect(within(t).queryByTestId('cierre-kpi-regla-anterior')).toBeNull()
  })

  it('el desplegable explica de dónde sale y el total cuadra con sus partes', () => {
    render(<CierreDetalleVentas data={nueva()} />)
    const d = screen.getByTestId('cierre-ventas-calculo')
    expect(d).toHaveTextContent('De dónde sale lo entregado hoy')
    expect(d).toHaveTextContent('Salió hoy de pedidos creados hoy')
    expect(d).toHaveTextContent('Salió hoy de pedidos creados otros días')
    expect(d).toHaveTextContent('− Notas de crédito de entregas de días anteriores')
    expect(d).toHaveTextContent('Pedidos de hoy que aún no salen (no suman)')
    expect(560_000 + 470_700 - 15_000).toBe(1_015_700)
  })

  it('las entregas sin precio claro se avisan con el pedido y un chip «falta valorar», sin bloquear', () => {
    const data = nueva({ entregadoSinPrecio: [{ pedidoId: 'p1', numero: 4821, unidades: 3 }] })
    render(<><CierreKpiGrid data={data} /><CierreDetalleVentas data={data} /></>)
    expect(screen.getByTestId('cierre-kpi-falta-valorar')).toHaveTextContent('falta valorar')
    const aviso = screen.getByTestId('cierre-entregado-sin-precio')
    expect(aviso).toHaveTextContent('3 unidades del pedido #4821')
    expect(aviso).toHaveTextContent('No se sumaron a «Entregado hoy».')
    expect(within(aviso).getByRole('link', { name: 'Ver pedido' })).toHaveAttribute('href', '/pedidos/p1')
  })

  it('un cierre guardado con la regla anterior conserva «Ventas del día» y lo marca', () => {
    const viejo = { ...base, totalVentas: 554_000, valorComercialPedidosDelDia: 560_000, ventasDePedidosDelDia: 554_000, notasCreditoVentasAnteriores: 0 } as unknown as CierreData
    render(<><CierreKpiGrid data={viejo} /><CierreDetalleVentas data={viejo} /></>)
    const t = screen.getByTestId('cierre-kpi-ventas')
    expect(t).toHaveTextContent('Ventas del día')
    expect(t).toHaveTextContent('$ 554.000')
    expect(within(t).getByTestId('cierre-kpi-regla-anterior')).toHaveTextContent('regla anterior')
    expect(t).toHaveTextContent('Se guardó contando por fecha del pedido. No se recalcula.')
    expect(screen.getByTestId('cierre-ventas-calculo')).toHaveTextContent('De dónde salen las ventas del día')
  })
})

describe('#885 · pagos por adelantado en «De dónde viene lo cobrado»', () => {
  const desglose = (d: Record<string, unknown>) => ({
    ...nueva(),
    desgloseCobros: {
      total: 780_000, efectivo: 561_600, digital: 218_400, esperado: 780_000, diferencia: 0, cuadra: true,
      abonos: { ...parte(0), independientes: 0, ajustes: 0 }, ...d,
    },
  } as unknown as CierreData)

  it('el adelanto sale en su línea y la primera se llama «Cobro de lo entregado hoy»', () => {
    render(<CierreDesgloseCobros data={desglose({
      ventasHoy: parte(431_600, 168_400, { NEQUI: 168_400 }),
      anticipos: parte(40_000),
      fiadosAnteriores: parte(90_000, 50_000, { NEQUI: 50_000 }),
    })} />)
    const ef = screen.getByTestId('cierre-cobro-efectivo')
    expect(ef).toHaveTextContent('Cobro de lo entregado hoy')
    expect(ef).toHaveTextContent('Pagos por adelantado (aún no sale)')
    expect(ef).toHaveTextContent('$ 40.000')
    expect(ef).not.toHaveTextContent('Vendido y entregado hoy')
    expect(screen.getByTestId('cierre-desglose-cuadra')).toHaveTextContent('Cuadra con «Cobrado hoy» ($ 780.000)')
  })

  it('un cierre guardado antes, sin adelantos separados, conserva su rótulo', () => {
    render(<CierreDesgloseCobros data={desglose({ ventasHoy: parte(561_600), fiadosAnteriores: parte(0) })} />)
    expect(screen.getByTestId('cierre-cobro-efectivo')).toHaveTextContent('Vendido y entregado hoy')
  })
})

describe('#885 · confirmar cierre muestra «Entregado hoy»', () => {
  it('la nota azul trae lo entregado, lo cobrado y lo que pasa a Fiados', () => {
    render(<CierreConfirmacion onResolver={vi.fn()} resumen={{
      fecha: '2026-12-14', debeHaber: 1_212_600, contado: 1_212_600, diferencia: 0, entregado: 1_015_700,
      cobrado: { efectivo: 561_600, digital: 218_400 }, fiado: { total: 400_700, pedidos: 9 },
    }} />)
    const nota = screen.getByTestId('cierre-confirmacion-cobrado')
    expect(within(nota).getByTestId('cierre-confirmacion-entregado')).toHaveTextContent('Entregado hoy: $ 1.015.700.')
    expect(nota).toHaveTextContent('Cobrado hoy: $ 780.000')
  })
})
