// #1029 HU-04 (#632) · El reporte para imprimir usa los mismos nombres que la pantalla del cierre
// (maquetas aprobadas por el PO el 15-dic).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import ReportePage from '../page'

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('fecha=2026-12-14') }))

const cierre = {
  fecha: '2026-12-14', numPedidos: 3, totalVentas: 412000, cobrado: 0, cobroVentasHoy: 0, cobroCartera: 0,
  fiado: 0, totalNotasCredito: 6000, efectivo: 0, transferencia: 0, nequi: 0, daviplata: 0, bono: 0, totalGastos: 0,
  reglaVentas: 'ENTREGA', notasCreditoEntregasAnteriores: 6000,
  ventasPorOrigen: [{ origen: 'PEDIDO', total: 318000, count: 21 }, { origen: 'VENTA_RAPIDA', total: 86000, count: 9 }, { origen: 'VENTA_LIBRE', total: 14000, count: 2 }],
  reglaVentasPorOrigen: 'ENTREGA',
  facturasEmitidas: 0, facturas: [], clientesNuevos: 0, descuentosRepartidorCount: 0,
  embarques: [{ numero: 2, repartidor: 'Luis', ruta: null, pacasAgua: 10, pacasHielo: 0, devueltasAgua: 3, devueltasHielo: 0, estado: 'EN_RUTA' }],
  pedidosCanceladosCount: 0, pedidosCanceladosTotal: 0, pedidosNoEntregadosCount: 2, pedidosNoEntregadosTotal: 20000, pedidosAnuladosCount: 0, pedidosAnuladosTotal: 0,
  horaCierre: '2026-12-14T23:00:00.000Z',
  postCierre: { pedidos: [{ id: 'p1', numero: 1891, cliente: 'Tienda', total: 24000, totalPagado: 0, saldo: 24000, estadoEntrega: 'PENDIENTE', origen: 'PEDIDO', pagos: [] }], embarques: [], gastos: [] },
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('#1029 HU-04 · reporte para imprimir', () => {
  it('usa los nombres de la pantalla y el tipo de venta cuadra con «Entregado hoy»', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ cierre }) })))
    const { container } = render(<ReportePage />)
    expect(await screen.findByText('Entregado por tipo de venta')).toBeInTheDocument()
    const texto = container.textContent ?? ''
    expect(texto).toContain('Venta en el punto')
    expect(texto).toContain('Correcciones de entregas anteriores')
    expect(texto).toContain('Suma = Entregado hoy')
    expect(texto).toContain('Inventario')
    expect(texto).toContain('Pedidos que no se vendieron')
    expect(texto).toContain('No se pudo entregar')
    expect(texto).toContain('Devolución de agua')
    expect(texto).toContain('En ruta')
    expect(texto).toContain('Total después de cerrar')
    for (const viejo of ['Ventas por Origen', 'Venta Rápida', 'Pedidos Perdidos', 'No Entregados', 'Dev. Agua', 'EN_RUTA', 'Total post-cierre'])
      expect(texto).not.toContain(viejo)
  })

  it('un cierre guardado antes conserva su cuadro sin la suma', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ cierre: { ...cierre, reglaVentasPorOrigen: undefined } }) })))
    const { container } = render(<ReportePage />)
    expect(await screen.findByText('Ventas por tipo de venta')).toBeInTheDocument()
    expect(container.textContent).not.toContain('Suma = Entregado hoy')
  })
})
