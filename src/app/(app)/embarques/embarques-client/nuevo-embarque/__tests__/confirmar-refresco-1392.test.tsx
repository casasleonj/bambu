import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { PasoConfirmar } from '../paso-confirmar'
import { initialData, type WizardState } from '../wizard-reducer'
import { fetchResilient } from '@/lib/fetch-resilient'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/lib/fetch-resilient', () => ({ fetchResilient: vi.fn() }))
vi.mock('@/hooks/use-stock-disponible', () => ({
  useStockDisponible: () => ({ stockDisponible: null, tieneStockEstimado: true, maxUnidades: 80 }),
  evaluarStockCarga: () => ({ hayStockInsuficiente: false, status: null, productosConDeficit: [], requiereMotivo: false }),
}))
vi.mock('../offline', () => ({ encolarEmbarqueConPedidos: vi.fn() }))

afterEach(() => vi.unstubAllGlobals())

describe('#1392 actualización de lista después de la asignación', () => {
  it.each([200, 409, 500, 401])('espera el resultado del PUT (%s) antes de refrescar', async (status) => {
    vi.mocked(fetchResilient).mockResolvedValue({ status: 'ok', statusCode: 201, data: { embarque: { id: 'e1' } } } as Awaited<ReturnType<typeof fetchResilient>>)
    let resolver!: (response: Response) => void
    const put = vi.fn(() => new Promise<Response>(resolve => { resolver = resolve }))
    vi.stubGlobal('fetch', put)
    const onDone = vi.fn()
    const dispatch = vi.fn()
    const data = initialData('07:00')
    const p = { id: 'p1', numero: 1, estadoEntrega: 'PENDIENTE', estadoPago: 'SIN_PAGO', embarqueId: null, fechaEntrega: null, horaPreferida: null, saldo: 6000, total: 6000, items: [{ id: 'i1', producto: 'PACA_AGUA', cantPedido: 2, cantEntrega: 0 }] }
    const state: WizardState = { fase: 'REVIEWING', data: { ...data, pedidos: [p], selectedIds: ['p1'], trabajadorId: 't1', carga: { ...data.carga, PACA_AGUA: 2 } } }
    render(<PasoConfirmar state={state} dispatch={dispatch} trabajadores={[{ id: 't1', nombre: 'QA', capacidadKg: 500 }]} rutas={[]} offlineId="offline-qa" onDone={onDone} onClose={vi.fn()} />)
    fireEvent.click(screen.getByTestId('wizard-crear'))
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    expect(onDone).not.toHaveBeenCalled()
    await act(async () => resolver(new Response(JSON.stringify(status === 409 ? { error: { message: 'No asignado' } } : {}), { status })))
    await waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith(true))
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: status === 200 ? 'SUCCESS' : 'CONFLICT' }))
  })
})
