import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { emptyStock } from '@/lib/embarque-capacidad'
import { PlanificarEmbarqueModal } from '../planificar-embarque-modal'

const asignar = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-asignar-embarque', () => ({ useAsignarEmbarque: () => ({ asignar, submitting: false }) }))
vi.mock('../../../embarques/[id]/mission-detail/recarga-modal', () => ({
  RecargaModal: (p: {onDone: () => void; propuestaCarga: {PACA_AGUA: number}}) => <button onClick={p.onDone}>Confirmar mercancía física {p.propuestaCarga.PACA_AGUA}</button>,
}))

const agua = (n: number) => ({ ...emptyStock(), PACA_AGUA: n })
const datos = (falta: number, limite = 86) => ({
  success: true, maxUnidades: limite, stockDisponible: agua(100), tieneStockEstimado: true,
  embarques: [{
    id: 'e1', numero: 111, numeroDia: 1, numeroViajeDia: 1, estado: 'EN_RUTA',
    horaSalida: null, trabajador: { nombre: 'Juan', capacidadKg: 1000 }, ruta: null,
    proyeccion: {
      comprometidas: 71, unidadesProyectadas: 81, pesoComprometidoKg: 810, motivoLimite: null,
      estadoCarga: 'VERIFICADA', disponibles: agua(10-falta), faltantesParaCargar: agua(falta),
    },
  }],
})
const respuesta = (d: ReturnType<typeof datos>) => ({ ok: true, json: async () => d })
const montar = () => render(<PlanificarEmbarqueModal pedidoId="p1" actorId="admin" userRole="ADMIN" embarquesCache={[]} onClose={vi.fn()} onDone={vi.fn()} />)
beforeEach(() => { asignar.mockReset(); asignar.mockResolvedValue({status:'ok'}) })

describe('planificar desde pedido', () => {
  it('usa máximo configurado y permite asignar cuando ya hay libres en ruta', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(datos(0))))
    montar()
    fireEvent.click(await screen.findByRole('button', { name: /Juan/ }))
    expect(screen.getByText('86 unidades')).toBeTruthy()
    expect(screen.getByRole('button', {name:'Confirmar asignación'})).not.toBeDisabled()
    fireEvent.click(screen.getByRole('button', {name:'Confirmar asignación'}))
    await waitFor(() => expect(asignar).toHaveBeenCalledWith('p1','e1'))
  })
  it('#1392 permite enviar agua y dejar hielo sin cargar desde Pedidos', async () => {
    const base = datos(0)
    const d = { ...base, pedido: { id: 'p1', numero: 3, items: [
      { id: 'a', producto: 'PACA_AGUA', cantPedido: 18, cantEntrega: 0 },
      { id: 'h', producto: 'PACA_HIELO', cantPedido: 2, cantEntrega: 0 },
    ] }, embarques: [{ ...base.embarques[0], proyeccion: { ...base.embarques[0].proyeccion,
      pesoActualKg: 710, disponibles: agua(10), faltantesParaCargar: { ...agua(8), PACA_HIELO: 2 },
    } }] }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(d)))
    montar()
    fireEvent.click(await screen.findByRole('button', { name: /Juan/ }))
    fireEvent.change(screen.getByTestId('reserva-3-PACA_AGUA'), { target: { value: '10' } })
    fireEvent.change(screen.getByTestId('reserva-3-PACA_HIELO'), { target: { value: '0' } })
    expect(screen.getByRole('button', { name: 'Confirmar asignación' })).not.toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar asignación' }))
    await waitFor(() => expect(asignar).toHaveBeenCalledWith('p1', 'e1', {
      reservaOperacionId: expect.any(String), reservasParciales: [{ pedidoId: 'p1', items: [
        { itemId: 'a', cantidad: 10, regalo: 0 }, { itemId: 'h', cantidad: 0, regalo: 0 },
      ] }],
    }))
  })
  it('stock de bodega no equivale a mercancía a bordo; registrar física y revalidar misma selección', async () => {
    const f = vi.fn().mockResolvedValueOnce(respuesta(datos(10))).mockResolvedValueOnce(respuesta(datos(0)))
    vi.stubGlobal('fetch', f)
    montar()
    fireEvent.click(await screen.findByRole('button', {name:/Juan/}))
    expect(screen.getByRole('button', {name:'Confirmar asignación'})).toBeDisabled()
    expect(screen.getByText(/Eso no significa que la mercancía esté en el vehículo/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', {name:'Registrar mercancía físicamente cargada'}))
    expect(asignar).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', {name:'Confirmar mercancía física 10'}))
    await waitFor(() => expect(screen.getByRole('button', {name:'Confirmar asignación'})).not.toBeDisabled())
    expect(asignar).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', {name:'Confirmar asignación'}))
    await waitFor(() => expect(asignar).toHaveBeenCalledWith('p1','e1'))
    expect(f.mock.calls.map(c => c[0])).toEqual(['/api/pedidos/p1/enviar','/api/pedidos/p1/enviar'])
  })
})
