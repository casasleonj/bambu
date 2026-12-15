// #1029 HU-04 (#632) · Lenguaje del cierre en la pantalla completa (maquetas aprobadas 15-dic, «Aprobar todo»).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import CierreClient from '../index'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { role: 'ADMIN' } } }) }))
vi.mock('@/hooks/use-polling-refetch', () => ({ usePollingRefetch: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const cierre = {
  fecha: '2026-03-14', numPedidos: 1, totalVentas: 90000, cobrado: 90000,
  cobroVentasHoy: 5000, cobroCartera: 5000, cobroCarteraEfectivo: 5000, cobroEfectivoHoy: 10000, cobroDigitalHoy: 0,
  fiado: 0, totalNotasCredito: 0,
  efectivo: 5000, transferencia: 0, nequi: 0, daviplata: 0, bono: 0, totalGastos: 0,
  ventasPorOrigen: [], facturasEmitidas: 0, facturas: [], embarques: [],
  descuentosRepartidorCount: 0, clientesNuevos: 0,
  comisionesAuto: { total: 0, repartidores: [] },
}
let respuestaCierre: Record<string, unknown> = { cierre, status: 'COMPLETO', embarquesPendientes: [] }
beforeEach(() => {
  respuestaCierre = { cierre, status: 'COMPLETO', embarquesPendientes: [] }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true, status: 200,
    json: async () => url.startsWith('/api/config') ? { config: { valor: '10000' } }
      : url === '/api/cierre/last' ? { cierre: null }
      : url === '/api/cierre/pendientes' ? { hoy: '2026-11-08', dias: [] }
      : respuestaCierre,
  })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('#1029 HU-04 · día abierto', () => {
  it('inventario en palabras y la confirmación habla del conteo del efectivo, no del arqueo', async () => {
    render(<CierreClient initialFecha="2026-03-14" />)
    for (const nombre of ['Agua', 'Hielo', 'Botellones']) expect(await screen.findByRole('heading', { name: nombre, level: 4 })).toBeInTheDocument()
    expect(screen.queryByText(/^Stock (Agua|Hielo|Botellones)$/)).toBeNull()
    expect(screen.getByText('Inventario cuadrado')).toBeInTheDocument()
    expect(screen.queryByText('Stock cuadrado')).toBeNull()
    expect(screen.getByText(/No podrás cambiar el conteo del efectivo/)).toBeInTheDocument()
    expect(screen.queryByText(/No podrás modificar el arqueo de caja/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Contar el efectivo' })).toBeInTheDocument()
  })
})

describe('#1029 HU-04 · día cerrado con movimientos después del cierre', () => {
  it('lo explica en palabras y sin nombres internos', async () => {
    respuestaCierre = {
      status: 'CERRADO',
      cierre: {
        ...cierre, netoCaja: 612000, horaCierre: '2026-03-14T23:00:00.000Z',
        postCierre: {
          pedidos: [{ id: 'p1', numero: 1891, cliente: 'Tienda', total: 12000, totalPagado: 0, saldo: 12000, estadoEntrega: 'PENDIENTE', origen: 'VENTA_RAPIDA', pagos: [] }],
          embarques: [], gastos: [{ categoria: 'Combustible', descripcion: 'Moto', monto: 8000 }],
        },
      },
    }
    render(<CierreClient initialFecha="2026-03-14" />)
    const titulo = await screen.findByRole('heading', { name: /Lo que pasó después de cerrar/ })
    const bloque = titulo.closest('div.rounded-xl') as HTMLElement
    expect(bloque).toHaveTextContent('Revisa con quien los registró')
    expect(bloque).not.toHaveTextContent('requieren conciliación')
    expect(bloque).toHaveTextContent('Pedidos creados después de cerrar')
    expect(bloque).toHaveTextContent('Gastos después de cerrar')
    expect(bloque).toHaveTextContent('(Venta en el punto)')
    expect(bloque).not.toHaveTextContent('VENTA_RAPIDA')
    expect(within(bloque).getByText('Dinero total del día al cerrar (con lo digital)')).toBeInTheDocument()
    expect(bloque).not.toHaveTextContent('Valor histórico')
    expect(screen.getByText('Lo que quedó guardado al cerrar el día')).toBeInTheDocument()
    expect(screen.queryByText(/antes de cerrar\.$/)).toBeNull()
  })
})
