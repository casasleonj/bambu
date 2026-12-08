// @tests #570 — diálogo «Registrar abono»: medio de pago, confirmación antes de guardar, errores y saldo cambiado.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import AbonoDeudaDialog from '../abono-deuda-dialog'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const abonoMock = vi.fn()
let cargarDeuda: () => Promise<unknown>
const deudaOk = (pendiente = 120_000) => ({ ok: true, status: 200, json: async () => ({ deuda: { montoPendiente: pendiente, trabajador: { nombre: 'Juan Pérez' }, descripcion: 'Adelanto' } }) })

beforeEach(() => {
  vi.clearAllMocks()
  cargarDeuda = async () => deudaOk()
  vi.stubGlobal('fetch', (url: unknown, init?: unknown) => String(url).endsWith('/abonar') ? abonoMock(url, init) : cargarDeuda())
})

async function abrir(onAbonado = vi.fn()) {
  render(<AbonoDeudaDialog deudaId="d1" onClose={vi.fn()} onAbonado={onAbonado} />)
  await screen.findByTestId('abono-revisar')
  return onAbonado
}

describe('#570 abono de deuda con medio de pago', () => {
  it('efectivo por defecto: dice que entra a la caja, pide confirmación y envía el medio', async () => {
    abonoMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({}) })
    const onAbonado = await abrir()
    fireEvent.change(screen.getByLabelText('Monto del Abono'), { target: { value: '50000' } })
    expect(screen.getByTestId('abono-efecto')).toHaveTextContent('Entra a la caja de hoy')
    fireEvent.click(screen.getByTestId('abono-revisar'))
    expect(screen.getByTestId('abono-confirmacion')).toHaveTextContent('Se suma a la caja de hoy')
    expect(abonoMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('abono-confirmar'))
    await waitFor(() => expect(onAbonado).toHaveBeenCalled())
    expect(JSON.parse(abonoMock.mock.calls[0][1].body)).toMatchObject({ monto: 50_000, metodo: 'EFECTIVO' })
  })

  it('transferencia: avisa que NO suma a la caja', async () => {
    await abrir()
    fireEvent.click(screen.getByTestId('abono-metodo-TRANSFERENCIA'))
    fireEvent.change(screen.getByLabelText('Monto del Abono'), { target: { value: '20000' } })
    expect(screen.getByTestId('abono-efecto')).toHaveTextContent('No suma a la caja')
  })

  it('un monto mayor al saldo no llega a la confirmación', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText('Monto del Abono'), { target: { value: '150000' } })
    fireEvent.click(screen.getByTestId('abono-revisar'))
    expect(screen.getByTestId('abono-error')).toHaveTextContent('supera la deuda pendiente')
    expect(screen.queryByTestId('abono-confirmacion')).toBeNull()
  })

  it('si el saldo cambió, recarga y vuelve al formulario para confirmar de nuevo', async () => {
    abonoMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'El abono (50000) excede la deuda pendiente (30000)' }) })
    await abrir()
    fireEvent.change(screen.getByLabelText('Monto del Abono'), { target: { value: '50000' } })
    fireEvent.click(screen.getByTestId('abono-revisar'))
    cargarDeuda = async () => deudaOk(30_000)
    fireEvent.click(screen.getByTestId('abono-confirmar'))
    expect(await screen.findByTestId('abono-error')).toHaveTextContent('La deuda cambió')
  })

  it('día cerrado (409): muestra el motivo y no deja el abono a medias', async () => {
    abonoMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'El día de hoy ya está cerrado: un abono en efectivo no puede sumarse a la caja.' }) })
    const onAbonado = await abrir()
    fireEvent.change(screen.getByLabelText('Monto del Abono'), { target: { value: '10000' } })
    fireEvent.click(screen.getByTestId('abono-revisar'))
    fireEvent.click(screen.getByTestId('abono-confirmar'))
    expect(await screen.findByTestId('abono-error')).toHaveTextContent('ya está cerrado')
    expect(onAbonado).not.toHaveBeenCalled()
  })
})
