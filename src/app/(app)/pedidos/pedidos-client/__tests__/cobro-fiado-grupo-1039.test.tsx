// #1039: el cobro desde una fila de Fiados consulta y registra solo ese grupo (un negocio, o lo pedido sin negocio)
// y avisa cuánto debe la persona en sus otros grupos, que este pago no toca.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CobroFiadoDialog } from '../cobro-fiado-dialog'
const mockFetch = vi.fn()
vi.mock('@/hooks/use-gestion-admin', () => ({ useGestionAdmin: () => ({ activa: false, repartidores: [] }) }))
vi.mock('@/lib/fetch-resilient', () => ({ fetchResilient: (...a: unknown[]) => mockFetch(...a) }))
vi.mock('@/lib/db/offline', () => ({ offlineDb: {} }))
vi.mock('@/lib/db/sync', () => ({ syncWithServer: vi.fn(), SYNC_ITEM_DONE_EVENT: 'sync-item-done' }))
const base = { clienteId: 'c1', clienteNombre: 'Juan Pérez', version: 'c'.repeat(64), metodosPorConfirmar: [] }
const tienda = { ...base, deudaTotal: 45000, grupo: { negocioId: 'n1', nombre: 'Tienda La Esquina' }, deudaOtrosGrupos: 12000,
  pedidos: [{ id: 'p2', numero: 1687, saldo: 45000, exigible: 45000, total: 45000, totalPagado: 0, fecha: '2026-12-03T15:00:00.000Z', factura: null }] }
let preparacion: Record<string, unknown> = tienda
const urls: string[] = []
beforeEach(() => {
  vi.clearAllMocks(); sessionStorage.clear(); urls.length = 0; preparacion = tienda
  global.fetch = vi.fn().mockImplementation(async (url: string) => { urls.push(url)
    return { ok: true, json: async () => url.includes('recientes') ? { resultados: [] } : { preparacion } } }) as unknown as typeof fetch
  mockFetch.mockResolvedValue({ status: 'offline', reason: 'network' })
})
async function pagar(monto: string) {
  await screen.findByLabelText('Medio 1')
  fireEvent.change(screen.getByLabelText('Medio 1'), { target: { value: 'EFECTIVO' } })
  fireEvent.change(screen.getByLabelText('Monto 1'), { target: { value: monto } })
  fireEvent.click(screen.getByRole('button', { name: 'Revisar reparto' }))
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`Registrar.*${monto.slice(0, 2)}`) }))
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1))
  return mockFetch.mock.calls[0][1].body as Record<string, unknown>
}

describe('CobroFiadoDialog por grupo (#1039)', () => {
  it('negocio: consulta y registra solo esa tienda, la nombra y avisa la deuda de sus otros grupos', async () => {
    render(<CobroFiadoDialog cliente={{ id: 'c1', nombre: 'Juan Pérez', negocioId: 'n1', nombreNegocio: 'Tienda La Esquina', etiqueta: 'Tienda La Esquina' }}
      actorId="u1" visible={false} userRole="ASISTENTE" onClose={vi.fn()} onRegistrado={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Registrar pago · Tienda La Esquina' })).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('deuda-otros-grupos').textContent).toMatch(/Juan Pérez también debe .*12\.000/))
    expect(urls.some(u => u.includes('clienteId=c1') && u.includes('negocioId=n1'))).toBe(true)
    expect(await pagar('45000')).toMatchObject({ clienteId: 'c1', negocioId: 'n1', versionDeuda: tienda.version })
  })

  it('sin negocio: manda negocioId null y consulta con el parámetro «sin-negocio»', async () => {
    preparacion = { ...tienda, grupo: { negocioId: null, nombre: null }, deudaOtrosGrupos: 0 }
    render(<CobroFiadoDialog cliente={{ id: 'c1', nombre: 'Juan Pérez', negocioId: null, nombreNegocio: null, etiqueta: 'Juan Pérez' }}
      actorId="u1" visible={false} userRole="ASISTENTE" onClose={vi.fn()} onRegistrado={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Registrar pago · Juan Pérez' })).toBeTruthy()
    expect(urls.some(u => u.includes('negocioId=sin-negocio'))).toBe(true)
    expect(screen.queryByTestId('deuda-otros-grupos')).toBeNull()
    const body = await pagar('45000')
    expect(body).toHaveProperty('negocioId', null)
  })

  it('un borrador guardado sin grupo (antes del cambio) sigue cobrando por titular', async () => {
    preparacion = { ...base, deudaTotal: 45000, pedidos: tienda.pedidos }
    render(<CobroFiadoDialog cliente={{ id: 'c1', nombre: 'Juan Pérez' }}
      actorId="u1" visible={false} userRole="ASISTENTE" onClose={vi.fn()} onRegistrado={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Registrar pago del cliente' })).toBeTruthy()
    expect(urls.some(u => u.includes('negocioId'))).toBe(false)
    expect(await pagar('45000')).not.toHaveProperty('negocioId')
  })
})
