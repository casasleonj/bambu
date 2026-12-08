// @tests #1075 — la venta libre del repartidor no calcula dinero con precios de respaldo.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const fetchResilient = vi.fn()
vi.mock('@/lib/fetch-resilient', () => ({ fetchResilient: (...a: unknown[]) => fetchResilient(...a) }))
vi.mock('@/lib/db/offline', () => ({
  offlineDb: { pedidos: { where: () => ({ equals: () => ({ count: async () => 0 }) }) }, failedItems: { count: async () => 0, where: () => ({ equals: () => ({ toArray: async () => [] }) }) } },
  queuePedidoOffline: vi.fn(),
}))
vi.mock('@/lib/db/sync', () => ({ syncWithServer: vi.fn() }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/hooks/use-polling-refetch', () => ({ usePollingRefetch: () => undefined }))
vi.mock('@/hooks/use-ahora', () => ({ useAhora: () => new Date('2026-12-02T15:00:00Z') }))
vi.mock('@/hooks/use-gps-capture', () => ({
  useGpsCapture: () => ({ coordinates: { lat: 6.2, lng: -75.5 }, error: null, loading: false, capture: vi.fn(), reset: vi.fn() }),
}))
vi.mock('@/lib/image-compress', () => ({ compressImage: vi.fn(async () => 'data:image/jpeg;base64,AAAA') }))
const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: (...a: unknown[]) => toastError(...a) } }))
vi.mock('next/image', () => ({ default: (p: { alt: string }) => <span>{p.alt}</span> }))

import { RepartidorClient } from '../repartidor-client'

const EMBARQUE = { id: 'e1', numero: 1, estado: 'EN_RUTA', pacasAgua: 0, pacasHielo: 0, pedidos: [] }

function abrirVentaLibre() {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, productos: [] }) })))
  render(<RepartidorClient trabajador={{ id: 't1', nombre: 'Juan' }} embarque={EMBARQUE} userRole="ADMIN" />)
  fireEvent.click(screen.getByTestId('btn-venta-libre'))
}

beforeEach(() => { vi.clearAllMocks(); fetchResilient.mockResolvedValue({ status: 'ok', statusCode: 200, data: { success: true } }) })

describe('#1075 · venta libre del repartidor sin total inventado', () => {
  it('con productos dice «Se calcula al confirmar» y no muestra una cifra de dinero', async () => {
    abrirVentaLibre()
    fireEvent.click(await screen.findByTestId('producto-PACA_AGUA-mas'))
    fireEvent.click(screen.getByTestId('producto-PACA_AGUA-mas'))
    fireEvent.click(screen.getByTestId('producto-PACA_AGUA-mas'))
    expect(screen.getByTestId('venta-libre-total-pendiente')).toHaveTextContent('Se calcula al confirmar')
    expect(document.body.textContent).not.toMatch(/19[.,]500|6[.,]500/)
    expect(screen.getByTestId('venta-libre-pagos-ayuda')).toHaveTextContent('El sistema calcula el total y el saldo al guardar')
  })

  it('sin productos muestra «—» y avisa que falta al menos un producto', async () => {
    abrirVentaLibre()
    expect(await screen.findByTestId('venta-libre-total-pendiente')).toHaveTextContent('—')
    fireEvent.click(screen.getByRole('button', { name: /Registrar Venta/ }))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Agrega al menos un producto'))
    expect(fetchResilient).not.toHaveBeenCalled()
  })
})
