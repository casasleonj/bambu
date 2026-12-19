// @tests #1029 / #833 — sueldo desde Cierre: fecha efectiva explícita y reglas históricas preservadas.
// #1029 HU-06 parte 2: la ventana pide al servidor la cuenta del redondeo (GET /api/nomina/redondeo) antes de habilitar el pago.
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
const abrir = async () => {
  fireEvent.click(screen.getByTestId('pagar-sueldo-c1'))
  await screen.findByTestId('redondeo-cuenta')
}
const confirmar = () => screen.getByRole('button', { name: /^Sí, le (entregué|pagué)/ })
const PAGAR = '/api/nomina/sueldo/pagar'
const pagos = () => fetchMock.mock.calls.filter((c) => c[0] === PAGAR)
/** Vista previa del servidor con saldo cero: efectivo redondea (400.000 ya es múltiplo de $100), otros medios exacto. */
const previa = (url: string) => {
  const metodo = new URL(url, 'http://x').searchParams.get('metodo')
  return { ok: true, status: 200, json: async () => ({ success: true, neto: 400000, estimado: true, redondeo: { metodo, redondea: metodo === 'EFECTIVO', saldoAnterior: 0, objetivo: 400000, entregado: 400000, ajuste: 0, saldoQueda: 0 } }) }
}
/** El pago responde con `pago`; la vista previa siempre responde. */
const servidor = (pago: () => Promise<unknown>) => fetchMock.mockImplementation((url: string) => url.startsWith('/api/nomina/redondeo') ? Promise.resolve(previa(url)) : pago())
const fecha = (value: string) => fireEvent.change(screen.getByTestId(`sueldo-fecha-${ID}`), { target: { value } })
const motivo = (value: string) => fireEvent.change(screen.getByTestId(`sueldo-motivo-${ID}`), { target: { value } })
const ok = () => ({ ok: true, status: 201, json: async () => ({ success: true }) })
beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
describe('SueldosQueTocan — fecha efectiva obligatoria', () => {
  it('al pulsar Pagar exige una fecha explícita, también por fuera de caja', async () => {
    servidor(async () => ok())
    montar()
    await abrir()
    expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toHaveValue('')
    expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toHaveAttribute('max', '2026-11-04')
    expect(confirmar()).toBeDisabled()
    fireEvent.click(confirmar())
    expect(pagos()).toHaveLength(0)
  })
  it('la fecha de hoy se envía explícitamente sin motivo y no afecta caja si es externo', async () => {
    servidor(async () => ok())
    const { onPagado } = montar()
    await abrir()
    fecha('2026-11-04')
    expect(screen.queryByTestId(`sueldo-motivo-${ID}`)).toBeNull()
    expect(screen.getByText('No se descuenta del efectivo de la caja')).toBeInTheDocument()
    fireEvent.click(confirmar())
    await waitFor(() => expect(onPagado).toHaveBeenCalled())
    expect(JSON.parse(pagos()[0][1].body)).toEqual({
      trabajadorId: 'c1', fecha: '2026-10-31', metodo: 'EFECTIVO', fueraDeCaja: true, fechaPago: '2026-11-04',
      saldoEsperado: 0, entregadoEsperado: 400000,
    })
  })
  it('fecha pasada, incluso anterior a la fecha programada: motivo obligatorio; se conserva el período', async () => {
    servidor(async () => ok())
    montar()
    fireEvent.change(screen.getByTestId('sueldo-medio-c1'), { target: { value: 'EFECTIVO' } })
    await abrir()
    fecha('2026-10-30')
    expect(confirmar()).toBeDisabled()
    motivo('  ')
    expect(confirmar()).toBeDisabled()
    motivo('Pago anticipado')
    expect(screen.getByText(/Sale de la caja del/)).toBeInTheDocument()
    expect(confirmar()).toBeEnabled()
    fireEvent.click(confirmar())
    await waitFor(() => expect(pagos()).toHaveLength(1))
    expect(JSON.parse(pagos()[0][1].body)).toEqual({
      trabajadorId: 'c1', fecha: '2026-10-31', metodo: 'EFECTIVO', fueraDeCaja: false, fechaPago: '2026-10-30', motivoFecha: 'Pago anticipado',
      saldoEsperado: 0, entregadoEsperado: 400000,
    })
  })
  it('rechaza fecha futura y fecha borrada', async () => {
    servidor(async () => ok())
    montar()
    await abrir()
    fecha('2026-11-05')
    expect(confirmar()).toBeDisabled()
    fecha('')
    expect(confirmar()).toBeDisabled()
    expect(pagos()).toHaveLength(0)
  })
  it('cancelar y volver a abrir no conserva una fecha no confirmada', async () => {
    servidor(async () => ok())
    montar()
    await abrir()
    fecha('2026-11-04')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    await abrir()
    expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toHaveValue('')
    expect(pagos()).toHaveLength(0)
  })
  it('un rechazo 422 conserva la fecha y muestra el error sin refrescar', async () => {
    servidor(async () => ({ ok: false, status: 422, json: async () => ({ error: { message: 'Fecha no válida' } }) }))
    const { onPagado } = montar()
    await abrir()
    fecha('2026-11-04')
    fireEvent.click(confirmar())
    expect(await screen.findByRole('alert')).toHaveTextContent('Fecha no válida')
    expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toHaveValue('2026-11-04')
    expect(onPagado).not.toHaveBeenCalled()
  })
  it('mientras se registra bloquea doble envío y edición de fecha/motivo', async () => {
    let resolver: (v: unknown) => void = () => undefined
    servidor(() => new Promise((r) => { resolver = r }))
    const { onPagado } = montar()
    await abrir()
    fecha('2026-11-02')
    motivo('Motivo válido')
    fireEvent.click(confirmar())
    await waitFor(() => expect(screen.getByTestId(`sueldo-fecha-${ID}`)).toBeDisabled())
    expect(screen.getByTestId(`sueldo-motivo-${ID}`)).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Comprobando pago…' }))
    expect(pagos()).toHaveLength(1)
    resolver(ok())
    await waitFor(() => expect(onPagado).toHaveBeenCalled())
  })
  it('si no hay respuesta no afirma que el pago fracasó y conserva el texto', async () => {
    servidor(async () => { throw new Error('offline') })
    montar()
    await abrir()
    fecha('2026-11-04')
    fireEvent.change(screen.getByTestId(`sueldo-observacion-${ID}`), { target: { value: '  Nota sin respuesta  ' } })
    fireEvent.click(confirmar())
    expect(await screen.findByRole('alert')).toHaveTextContent('No sabemos si el pago se registró')
    // #1264: el modal sigue abierto, el texto tecleado se conserva y la observación queda en solo lectura.
    expect(screen.getByTestId(`sueldo-observacion-${ID}`)).toHaveValue('  Nota sin respuesta  ')
    expect(screen.getByTestId(`sueldo-observacion-${ID}`)).toBeDisabled()
  })
  it('sin permiso o con día cerrado no ofrece Pagar', () => {
    const { unmount } = render(<SueldosQueTocan sueldos={[trabajador]} puedePagar={false} diaCerrado={false} onPagado={vi.fn()} />)
    expect(screen.queryByTestId('pagar-sueldo-c1')).toBeNull()
    unmount()
    montar({ diaCerrado: true })
    expect(screen.queryByTestId('pagar-sueldo-c1')).toBeNull()
  })
})
