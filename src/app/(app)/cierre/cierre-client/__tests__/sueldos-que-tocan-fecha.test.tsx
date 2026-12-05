// @tests #1029 / #833 — sueldo desde Cierre: fecha efectiva explícita y reglas históricas preservadas.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SueldosQueTocan } from '../sueldos-que-tocan'

vi.mock('@/lib/dates', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/dates')>(),
  todayStringBogota: () => '2026-11-04',
}))
const toastOk = vi.fn()
const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { success: (...a: unknown[]) => toastOk(...a), error: (...a: unknown[]) => toastError(...a) } }))
const fetchMock = vi.fn()
const trabajador = { trabajadorId: 'c1', nombre: 'Trabajador sintético', rol: 'ADMIN', fecha: '2026-10-31', monto: 400000, fueraDeCaja: true }
const ID = 'c1-2026-10-31'
function montar(over: Partial<React.ComponentProps<typeof SueldosQueTocan>> = {}) {
  const onPagado = vi.fn()
  render(<SueldosQueTocan sueldos={[trabajador]} puedePagar diaCerrado={false} onPagado={onPagado} {...over} />)
  return { onPagado }
}
const abrir = () => fireEvent.click(screen.getByTestId('pagar-sueldo-c1'))
const confirmar = () => screen.getByRole('button', { name: 'Confirmar pago' })
const fecha = (value: string) => fireEvent.change(screen.getByTestId(`sueldo-fecha-${ID}`), { target: { value } })
const motivo = (value: string) => fireEvent.change(screen.getByTestId(`sueldo-motivo-${ID}`), { target: { value } })
const ok = () => ({ ok: true, status: 201, json: async () => ({ success: true }) })
beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
describe('SueldosQueTocan — fecha efectiva obligatoria', () => {
  it('al pulsar Pagar exige una fecha explícita, también por fuera de caja', () => {
    montar()
    abrir()
    expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toHaveValue('')
    expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toHaveAttribute('max', '2026-11-04')
    expect(confirmar()).toBeDisabled()
    fireEvent.click(confirmar())
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('la fecha de hoy se envía explícitamente sin motivo y no afecta caja si es externo', async () => {
    fetchMock.mockResolvedValue(ok())
    const { onPagado } = montar()
    abrir()
    fecha('2026-11-04')
    expect(screen.queryByTestId(`sueldo-motivo-${ID}`)).toBeNull()
    expect(screen.getByText('No se descuenta del efectivo de la caja')).toBeInTheDocument()
    fireEvent.click(confirmar())
    await waitFor(() => expect(onPagado).toHaveBeenCalled())
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      trabajadorId: 'c1', fecha: '2026-10-31', metodo: 'EFECTIVO', fueraDeCaja: true, fechaPago: '2026-11-04',
    })
  })
  it('fecha pasada, incluso anterior a la fecha programada: motivo obligatorio; se conserva el período', async () => {
    fetchMock.mockResolvedValue(ok())
    montar()
    fireEvent.change(screen.getByTestId('sueldo-medio-c1'), { target: { value: 'EFECTIVO' } })
    abrir()
    fecha('2026-10-30')
    expect(confirmar()).toBeDisabled()
    motivo('  ')
    expect(confirmar()).toBeDisabled()
    motivo('Pago anticipado')
    expect(screen.getByText(/Sale de la caja del/)).toBeInTheDocument()
    expect(confirmar()).toBeEnabled()
    fireEvent.click(confirmar())
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      trabajadorId: 'c1', fecha: '2026-10-31', metodo: 'EFECTIVO', fueraDeCaja: false, fechaPago: '2026-10-30', motivoFecha: 'Pago anticipado',
    })
  })
  it('rechaza fecha futura y fecha borrada', () => {
    montar()
    abrir()
    fecha('2026-11-05')
    expect(confirmar()).toBeDisabled()
    fecha('')
    expect(confirmar()).toBeDisabled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('cancelar y volver a abrir no conserva una fecha no confirmada', () => {
    montar()
    abrir()
    fecha('2026-11-04')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    abrir()
    expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toHaveValue('')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('un rechazo 422 conserva la fecha y muestra el error sin refrescar', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 422, json: async () => ({ error: { message: 'Fecha no válida' } }) })
    const { onPagado } = montar()
    abrir()
    fecha('2026-11-04')
    fireEvent.click(confirmar())
    expect(await screen.findByRole('alert')).toHaveTextContent('Fecha no válida')
    expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toHaveValue('2026-11-04')
    expect(onPagado).not.toHaveBeenCalled()
  })
  it('mientras se registra bloquea doble envío y edición de fecha/motivo', async () => {
    let resolver: (v: unknown) => void = () => undefined
    fetchMock.mockReturnValue(new Promise((r) => { resolver = r }))
    const { onPagado } = montar()
    abrir()
    fecha('2026-11-02')
    motivo('Motivo válido')
    fireEvent.click(confirmar())
    await waitFor(() => expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toBeDisabled())
    expect(screen.getByTestId(`sueldo-motivo-${ID}`)).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Comprobando pago…' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    resolver(ok())
    await waitFor(() => expect(onPagado).toHaveBeenCalled())
  })
  it('si no hay respuesta no afirma que el pago fracasó', async () => {
    fetchMock.mockRejectedValue(new Error('offline'))
    montar()
    abrir()
    fecha('2026-11-04')
    fireEvent.click(confirmar())
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo comprobar el resultado del pago')
  })
  it('sin permiso o con día cerrado no ofrece Pagar', () => {
    const { unmount } = render(<SueldosQueTocan sueldos={[trabajador]} puedePagar={false} diaCerrado={false} onPagado={vi.fn()} />)
    expect(screen.queryByTestId('pagar-sueldo-c1')).toBeNull()
    unmount()
    montar({ diaCerrado: true })
    expect(screen.queryByTestId('pagar-sueldo-c1')).toBeNull()
  })
})
