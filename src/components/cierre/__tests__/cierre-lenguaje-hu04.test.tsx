// #1029 HU-04 (#632) · Lenguaje del cierre según las maquetas aprobadas por el PO (15-dic, «Aprobar todo»).
// Solo cambian textos y el cuadro «Entregado hoy por tipo de venta», que ahora suma igual a «Entregado hoy».
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { CierreDetalleVentas, CierreKpiGrid } from '@/components/cierre/cierre-kpi-grid'
import CierreHeader from '@/components/cierre/cierre-header'
import { etiquetaOrigen, etiquetaEstadoEmbarque } from '@/lib/etiquetas-cierre'
import type { CierreData } from '@/app/(app)/cierre/cierre-client/types'

const base = {
  fecha: '2026-12-14', numPedidos: 3, totalVentas: 412_000, cobrado: 0, cobroVentasHoy: 0, cobroCartera: 0,
  fiado: 0, totalNotasCredito: 6_000, facturasEmitidas: 0, clientesNuevos: 0, descuentosRepartidorCount: 0,
  reglaVentas: 'ENTREGA', entregadoPedidosDelDia: 300_000, entregadoPedidosAnteriores: 118_000,
  notasCreditoEntregasAnteriores: 6_000, notasCreditoSinAjusteVentas: 0, pendientePedidosDelDia: 0, entregadoSinPrecio: [],
  ventasPorOrigen: [
    { origen: 'PEDIDO', total: 318_000, count: 21 },
    { origen: 'VENTA_RAPIDA', total: 86_000, count: 9 },
    { origen: 'VENTA_LIBRE', total: 14_000, count: 2 },
  ],
  reglaVentasPorOrigen: 'ENTREGA',
}
const datos = (extra: Record<string, unknown> = {}) => ({ ...base, ...extra } as unknown as CierreData)

describe('#1029 HU-04 · entregado hoy por tipo de venta', () => {
  it('se llama «Entregado hoy por tipo de venta», resta las correcciones anteriores y dice que cuadra', () => {
    render(<CierreDetalleVentas data={datos()} />)
    const c = screen.getByTestId('cierre-por-tipo-venta')
    expect(c).toHaveTextContent('Entregado hoy por tipo de venta')
    expect(c).toHaveTextContent('Venta en el punto')
    expect(c).toHaveTextContent('− Correcciones de entregas anteriores')
    expect(within(c).getByTestId('cierre-por-tipo-cuadre')).toHaveTextContent('cuadra')
    expect(within(c).getByTestId('cierre-por-tipo-cuadre')).not.toHaveTextContent('no cuadra')
    expect(c).toHaveTextContent(/412\.000/)
  })

  it('si no cuadra lo dice con la diferencia, sin bloquear', () => {
    render(<CierreDetalleVentas data={datos({ totalVentas: 410_000 })} />)
    expect(screen.getByTestId('cierre-por-tipo-cuadre')).toHaveTextContent(/no cuadra por \$\s*2\.000/)
  })

  it('un cierre guardado antes conserva su cuadro como se guardó: título anterior y sin suma', () => {
    render(<CierreDetalleVentas data={datos({ reglaVentasPorOrigen: undefined })} />)
    const c = screen.getByTestId('cierre-por-tipo-venta')
    expect(c).toHaveTextContent('Ventas por tipo de venta')
    expect(within(c).queryByTestId('cierre-por-tipo-cuadre')).toBeNull()
    expect(c).not.toHaveTextContent('Correcciones de entregas anteriores')
  })
})

describe('#1029 HU-04 · nombres internos y palabras técnicas fuera de la pantalla', () => {
  it('los tipos de venta y estados de embarque se ven en palabras', () => {
    expect(etiquetaOrigen('VENTA_RAPIDA')).toBe('Venta en el punto')
    expect(etiquetaOrigen('RECURRENTE')).toBe('Pedido habitual')
    expect(etiquetaOrigen('RARO')).toBe('Otro')
    expect(etiquetaEstadoEmbarque('EN_RUTA')).toBe('En ruta')
    expect(etiquetaEstadoEmbarque('ABIERTO')).toBe('Abierto')
    expect(etiquetaEstadoEmbarque('CERRADO')).toBe('Cerrado')
    expect(etiquetaEstadoEmbarque('CANCELADO')).toBe('Cancelado')
  })

  it('embarques en palabras y «No se pudo entregar»', () => {
    render(<CierreDetalleVentas data={datos({
      embarques: [{ numero: 1, repartidor: 'Carlos', ruta: null, pacasAgua: 10, pacasHielo: 0, estado: 'EN_RUTA' }],
      pedidosNoEntregadosCount: 2, pedidosNoEntregadosTotal: 20_000,
    })} />)
    const d = screen.getByTestId('cierre-mas-detalle')
    expect(d).toHaveTextContent('En ruta')
    expect(d).not.toHaveTextContent('EN_RUTA')
    expect(d).toHaveTextContent('No se pudo entregar')
    expect(d).not.toHaveTextContent('No entregados')
  })

  it('la ayuda del fiado al corte no usa «cartera»', () => {
    const { container } = render(<CierreKpiGrid data={datos()} />)
    expect(container.innerHTML).not.toMatch(/cartera/i)
  })

  it('el encabezado habla de lo entregado y no repite la instrucción en un día ya cerrado', () => {
    const { rerender } = render(<CierreHeader fecha="2026-12-14" totalVentas={0} status={null} embarquesPendientes={0} />)
    expect(screen.getByText('Revisa lo entregado, lo cobrado y el efectivo antes de cerrar.')).toBeInTheDocument()
    rerender(<CierreHeader fecha="2026-12-14" totalVentas={0} status={null} embarquesPendientes={0} paso={3} />)
    expect(screen.queryByText(/antes de cerrar/)).toBeNull()
  })
})
