// @tests #644 — «Sueldos que tocan» en el cierre: se ven los sueldos cumplidos sin pagar, se paga con el medio elegido
// (el del administrador viene «por fuera de la caja») y quien no puede pagar o el día cerrado no ve el botón.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SueldosQueTocan } from '../sueldos-que-tocan'
import { todayStringBogota } from '@/lib/dates'

const toastOk = vi.fn()
const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { success: (...a: unknown[]) => toastOk(...a), error: (...a: unknown[]) => toastError(...a) } }))

const fetchMock = vi.fn()
const carlos = { trabajadorId: 'c1', nombre: 'Carlos Pérez', rol: 'SELLADOR', fecha: '2026-10-31', monto: 400000, fueraDeCaja: false }
const admin = { trabajadorId: 'a1', nombre: 'Administrador', rol: 'ADMIN', fecha: '2026-10-31', monto: 1500000, fueraDeCaja: true }

const PAGAR = '/api/nomina/sueldo/pagar'
const pagos = () => fetchMock.mock.calls.filter((c) => c[0] === PAGAR)
const previas = () => fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('/api/nomina/redondeo'))
const CONFIRMAR = /^Sí, le (entregué|pagué) \$/
/** Vista previa del servidor: monto del sueldo + `saldo`; efectivo redondea a la centena, otros medios exacto. */
function previa(url: string, saldo = 0) {
  const q = new URL(url, 'http://x').searchParams
  const metodo = q.get('metodo')
  const neto = q.get('trabajadorId') === 'a1' ? 1500000 : 400000
  const objetivo = neto + saldo
  const redondea = metodo === 'EFECTIVO'
  const entregado = redondea ? Math.floor((objetivo + 50) / 100) * 100 : Math.max(0, objetivo)
  return { ok: true, status: 200, json: async () => ({ success: true, neto, estimado: true, redondeo: { metodo, redondea, saldoAnterior: saldo, objetivo, entregado, ajuste: entregado - neto, saldoQueda: objetivo - entregado } }) }
}
const servidor = (pago: () => Promise<unknown>, saldo: () => number = () => 0) =>
  fetchMock.mockImplementation((url: string) => url.startsWith('/api/nomina/redondeo') ? Promise.resolve(previa(url, saldo())) : pago())

function montar(over: Partial<React.ComponentProps<typeof SueldosQueTocan>> = {}) {
  const onPagado = vi.fn()
  render(<SueldosQueTocan sueldos={[carlos, admin]} puedePagar diaCerrado={false} onPagado={onPagado} {...over} />)
  return { onPagado }
}

beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

describe('SueldosQueTocan', () => {
  it('sin sueldos pendientes lo dice en palabras', () => {
    montar({ sueldos: [] })
    expect(screen.getByTestId('sueldos-vacio')).toBeInTheDocument()
  })

  it('el administrador viene «por fuera de la caja» y el resto en efectivo de la caja', () => {
    montar()
    expect((screen.getByTestId('sueldo-medio-a1') as HTMLSelectElement).value).toBe('FUERA_DE_CAJA')
    expect((screen.getByTestId('sueldo-medio-c1') as HTMLSelectElement).value).toBe('EFECTIVO')
  })

  it('pide confirmación y paga con el medio elegido; después refresca', async () => {
    servidor(async () => ({ ok: true, status: 201, json: async () => ({ success: true }) }))
    const { onPagado } = montar()
    fireEvent.change(screen.getByTestId('sueldo-medio-c1'), { target: { value: 'NEQUI' } })
    fireEvent.click(screen.getByTestId('pagar-sueldo-c1'))
    expect(pagos()).toHaveLength(0)
    fireEvent.change(screen.getByLabelText('Día en que se entregó el dinero'), { target: { value: todayStringBogota() } })
    await screen.findByTestId('redondeo-cuenta')
    fireEvent.click(screen.getByRole('button', { name: CONFIRMAR }))

    await waitFor(() => expect(onPagado).toHaveBeenCalled())
    expect(previas()[0][0]).toBe('/api/nomina/redondeo?trabajadorId=c1&fecha=2026-10-31&metodo=NEQUI')
    expect(JSON.parse(pagos()[0][1].body)).toEqual({ trabajadorId: 'c1', fecha: '2026-10-31', metodo: 'NEQUI', fueraDeCaja: false, fechaPago: todayStringBogota(), saldoEsperado: 0, entregadoEsperado: 400000 })
    expect(toastOk).toHaveBeenCalled()
  })

  it('el pago «por fuera de la caja» viaja como efectivo fuera de la caja', async () => {
    servidor(async () => ({ ok: true, status: 201, json: async () => ({ success: true }) }))
    montar()
    fireEvent.click(screen.getByTestId('pagar-sueldo-a1'))
    fireEvent.change(screen.getByLabelText('Día en que se entregó el dinero'), { target: { value: todayStringBogota() } })
    await screen.findByTestId('redondeo-cuenta')
    fireEvent.click(screen.getByRole('button', { name: CONFIRMAR }))
    await waitFor(() => expect(pagos()).toHaveLength(1))
    expect(JSON.parse(pagos()[0][1].body)).toMatchObject({ trabajadorId: 'a1', metodo: 'EFECTIVO', fueraDeCaja: true })
  })

  it('cancelar la confirmación no paga nada', async () => {
    servidor(async () => ({ ok: true, status: 201, json: async () => ({ success: true }) }))
    montar()
    fireEvent.click(screen.getByTestId('pagar-sueldo-c1'))
    fireEvent.click(await screen.findByRole('button', { name: /cancelar/i }))
    await waitFor(() => expect(screen.queryByTestId('confirmar-pago-sueldo')).toBeNull())
    expect(pagos()).toHaveLength(0)
  })

  it('un error del servidor muestra su mensaje y refresca la pantalla', async () => {
    servidor(async () => ({ ok: false, status: 409, json: async () => ({ error: { message: 'Ese sueldo no está pendiente', code: 'SUELDO_NO_PENDIENTE' } }) }))
    const { onPagado } = montar()
    fireEvent.click(screen.getByTestId('pagar-sueldo-c1'))
    fireEvent.change(screen.getByLabelText('Día en que se entregó el dinero'), { target: { value: todayStringBogota() } })
    await screen.findByTestId('redondeo-cuenta')
    fireEvent.click(screen.getByRole('button', { name: CONFIRMAR }))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Ese sueldo no está pendiente'))
    expect(onPagado).toHaveBeenCalled()
  })

  // #1029 HU-06 parte 2 — maquetas aprobadas: fila con saldo, ventana con la cuenta, estados de carga, error y «cambió».
  it('la fila muestra el saldo a favor y el botón dice lo que se entrega redondeado', () => {
    montar({ sueldos: [{ ...carlos, monto: 345250, saldoRedondeo: 20 }] })
    expect(screen.getByTestId('sueldo-saldo-c1')).toHaveTextContent('+$ 20 a su favor del pago anterior')
    expect(screen.getByTestId('pagar-sueldo-c1')).toHaveTextContent('Pagar $ 345.300')
    expect(screen.getByTestId('sueldo-explica-c1')).toHaveTextContent('Sueldo $ 345.250 + $ 20 a su favor, redondeado a $ 345.300.')
    fireEvent.change(screen.getByTestId('sueldo-medio-c1'), { target: { value: 'NEQUI' } })
    expect(screen.getByTestId('pagar-sueldo-c1')).toHaveTextContent('Pagar $ 345.270')
  })

  it('sin saldo (o respuesta antigua) la fila queda como antes', () => {
    montar({ sueldos: [carlos, { ...admin, saldoRedondeo: 0 }] })
    expect(screen.queryByTestId('sueldo-saldo-c1')).toBeNull()
    expect(screen.queryByTestId('sueldo-saldo-a1')).toBeNull()
    expect(screen.getByTestId('pagar-sueldo-c1')).toHaveTextContent('Pagar $ 400.000')
    expect(screen.getByTestId('sueldo-explica-c1')).toHaveTextContent('Confirmarás de qué día salió el efectivo.')
  })

  it('la ventana muestra la cuenta del servidor y el botón con lo entregado; el pago manda lo que se mostró', async () => {
    servidor(async () => ({ ok: true, status: 201, json: async () => ({ success: true, entregado: 400000, saldoRedondeo: -30 }) }), () => -30)
    const { onPagado } = montar()
    fireEvent.click(screen.getByTestId('pagar-sueldo-c1'))
    expect(screen.getByTestId('descuento-cargando')).toHaveTextContent('Calculando saldo de redondeo…')
    expect(screen.getByRole('button', { name: /^Sí, le entregué…/ })).toBeDisabled()
    expect(await screen.findByTestId('redondeo-entregado')).toHaveTextContent('$ 400.000')
    expect(screen.getByTestId('redondeo-saldo-anterior')).toHaveTextContent('Debe del pago anterior')
    fireEvent.change(screen.getByLabelText('Día en que se entregó el dinero'), { target: { value: todayStringBogota() } })
    fireEvent.click(screen.getByRole('button', { name: /^Sí, le entregué \$\s400\.000$/ }))
    await waitFor(() => expect(onPagado).toHaveBeenCalled())
    expect(JSON.parse(pagos()[0][1].body)).toMatchObject({ saldoEsperado: -30, entregadoEsperado: 400000 })
    const aviso = String(toastOk.mock.calls[0][0]).replace(/\s/g, ' ')
    expect(aviso).toContain('Sueldo pagado a Carlos Pérez: $ 400.000 en efectivo')
    expect(aviso).toContain('Se pagaron $ 30 de más; se descuentan de su próximo pago')
  })

  it('si no se pudo calcular el redondeo no deja pagar y permite reintentar', async () => {
    let falla = true
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/nomina/redondeo')) return Promise.resolve(falla ? { ok: false, status: 500, json: async () => ({ error: { message: 'x' } }) } : previa(url))
      return Promise.resolve({ ok: true, status: 201, json: async () => ({ success: true }) })
    })
    montar()
    fireEvent.click(screen.getByTestId('pagar-sueldo-c1'))
    expect(await screen.findByTestId('descuento-error')).toHaveTextContent('No se pudo calcular el saldo de redondeo. No se pagó nada.')
    fireEvent.change(screen.getByLabelText('Día en que se entregó el dinero'), { target: { value: todayStringBogota() } })
    expect(screen.getByRole('button', { name: /^Sí, le entregué…/ })).toBeDisabled()
    falla = false
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByTestId('redondeo-entregado')).toHaveTextContent('$ 400.000')
    expect(pagos()).toHaveLength(0)
  })

  it('si el saldo cambió (409) no paga, avisa con la cifra nueva, vuelve a pedir la cuenta y no cierra la ventana', async () => {
    let saldo = 0
    servidor(async () => ({ ok: false, status: 409, json: async () => ({ error: { message: 'cambió', code: 'SALDO_REDONDEO_CAMBIO', impacto: { total: 400000, saldo: -60, entregado: 399900 } } }) }), () => saldo)
    const { onPagado } = montar()
    fireEvent.click(screen.getByTestId('pagar-sueldo-c1'))
    await screen.findByTestId('redondeo-cuenta')
    fireEvent.change(screen.getByLabelText('Día en que se entregó el dinero'), { target: { value: todayStringBogota() } })
    saldo = -60
    fireEvent.click(screen.getByRole('button', { name: /^Sí, le entregué \$\s400\.000$/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pagó nada. Ahora se entregan $ 399.900.')
    expect(await screen.findByRole('button', { name: /^Sí, le entregué \$\s399\.900$/ })).toBeEnabled()
    expect(previas()).toHaveLength(2)
    expect(onPagado).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('sin permiso o con el día cerrado no ofrece pagar', () => {
    montar({ puedePagar: false })
    expect(screen.queryByTestId('pagar-sueldo-c1')).toBeNull()
  })
  it('con el día cerrado tampoco', () => {
    montar({ diaCerrado: true })
    expect(screen.queryByTestId('pagar-sueldo-c1')).toBeNull()
  })
})
