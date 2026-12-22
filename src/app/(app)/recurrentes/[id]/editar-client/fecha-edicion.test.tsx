import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EditarRecurrenteClient, type PlantillaSerialized } from './index'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/direccion-indicator', () => ({ DireccionIndicator: () => null }))

const plantilla: PlantillaSerialized = {
  id: 'habitual', clienteId: 'cliente', activo: true, cadaNDias: 7, canal: 'DOMICILIO',
  horaPreferida: null, productos: { PACA_AGUA: 10 }, notas: null, saltos: [],
  ultimaGeneracion: null, proxGeneracion: '2026-12-23T05:00:00.000Z', updatedAt: '2026-12-16T15:00:00.000Z',
  cliente: { id: 'cliente', nombre: 'Cliente de prueba', telefono: '', barrio: null, direccion: 'Calle 1', linkUbicacion: null },
}
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
  new Response(JSON.stringify({ success: true, productos: [] }), { status: 200 }),
)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-17T13:00:00Z'))
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function actualizar() {
  return fetchMock.mock.calls.find(([url, init]) => url === '/api/recurrentes?id=habitual' && init?.method === 'PUT')
}

describe('Editor de fechas de pedidos habituales', () => {
  it('permite cambiar la primera entrega y avisa cuándo se mueve el domingo', async () => {
    render(<EditarRecurrenteClient plantilla={plantilla} />)
    const fecha = screen.getByLabelText(/primera entrega/i)
    expect(fecha).toHaveValue('2026-12-23')
    fireEvent.change(fecha, { target: { value: '2026-12-20' } })
    expect(screen.getByText(/ese día es domingo/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /guardar cambios/i }))
    await waitFor(() => expect(actualizar()).toBeDefined())
    expect(JSON.parse(String(actualizar()?.[1]?.body))).toMatchObject({
      fechaInicio: '2026-12-20', versionEsperada: plantilla.updatedAt,
    })
  })

  it('muestra próxima entrega si ya generó y no reenvía la fecha intacta', async () => {
    render(<EditarRecurrenteClient plantilla={{ ...plantilla, ultimaGeneracion: '2026-12-16T05:00:00.000Z' }} />)
    expect(screen.getByLabelText(/próxima entrega/i)).toHaveValue('2026-12-23')
    fireEvent.change(screen.getByPlaceholderText(/notas adicionales/i), { target: { value: 'Tocar timbre' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar cambios/i }))
    await waitFor(() => expect(actualizar()).toBeDefined())
    const body = JSON.parse(String(actualizar()?.[1]?.body))
    expect(body).toMatchObject({ notas: 'Tocar timbre' })
    expect(body).not.toHaveProperty('fechaInicio')
  })
})
