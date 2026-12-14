// @tests #569 — vista previa y envío del descuento de deudas al pagar la comisión.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { ComisionesRepartidores } from '../comisiones-repartidores'
import { todayStringBogota } from '@/lib/dates'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const pagoMock = vi.fn()
let vistaRespuesta: () => Promise<unknown>
const vista = (over: Record<string, unknown> = {}) => ({ ok: true, status: 200, json: async () => ({ success: true, bruto: 80_000, descuento: 32_000, neto: 48_000, vencidoSinCobrar: 0,
  autorizacion: { porcentaje: 40, referencia: 'F-1' }, sinAutorizacionConDeuda: false,
  // #1029 HU-06: sin saldo de redondeo; el neto ya es múltiplo de $100.
  redondeo: { redondea: true, saldoAnterior: 0, objetivo: 48_000, entregado: 48_000, ajuste: 0, saldoQueda: 0 }, ...over }) })
const germain = { trabajadorId: 'g1', nombre: 'Germain León', total: 80_000, pagado: 0, pendiente: 80_000 }

beforeEach(() => {
  vi.clearAllMocks()
  vistaRespuesta = async () => vista()
  vi.stubGlobal('fetch', (url: unknown, init?: unknown) => String(url).includes('/api/nomina/dia/descuento') ? vistaRespuesta() : pagoMock(url, init))
})

const abrir = () => {
  render(<ComisionesRepartidores fecha="2026-12-07" repartidores={[germain]} puedePagar diaCerrado={false} onPagado={vi.fn()} />)
  fireEvent.click(screen.getByTestId('pagar-comision-g1'))
}

describe('#569 descuento de deudas al pagar', () => {
  it('muestra bruto, descuento y neto, y envía el descuento esperado', async () => {
    pagoMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ pago: { monto: 80_000, descuentoDeuda: 32_000, entregado: 48_000, metodo: 'EFECTIVO', fechaPagoReal: todayStringBogota() } }) })
    abrir()
    const bloque = await screen.findByTestId('descuento-deuda')
    expect(bloque).toHaveTextContent('Neto a pagar')
    expect(bloque).toHaveTextContent('32.000')
    expect(bloque).toHaveTextContent('48.000')
    fireEvent.click(screen.getByRole('button', { name: /^Sí, le (entregué|pagué)/ }))
    await waitFor(() => expect(pagoMock).toHaveBeenCalled())
    expect(JSON.parse(pagoMock.mock.calls[0][1].body)).toMatchObject({ montoEsperado: 80_000, descuentoEsperado: 32_000 })
  })

  it('mientras calcula no deja confirmar', async () => {
    let resolver: (v: unknown) => void = () => {}
    vistaRespuesta = () => new Promise((r) => { resolver = r })
    abrir()
    expect(screen.getByTestId('descuento-cargando')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Sí, le (entregué|pagué)/ })).toBeDisabled()
    resolver(vista({ descuento: 0, neto: 80_000, sinAutorizacionConDeuda: false, autorizacion: null }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Sí, le (entregué|pagué)/ })).toBeEnabled())
  })

  it('sin autorización y con deuda: avisa y permite pagar completo', async () => {
    vistaRespuesta = async () => vista({ descuento: 0, neto: 80_000, autorizacion: null, sinAutorizacionConDeuda: true })
    abrir()
    expect(await screen.findByTestId('descuento-sin-autorizacion')).toHaveTextContent('no tiene autorización registrada')
    expect(screen.getByRole('button', { name: /^Sí, le (entregué|pagué)/ })).toBeEnabled()
  })

  it('si falla el cálculo no se puede pagar y se puede reintentar', async () => {
    vistaRespuesta = async () => ({ ok: false, status: 500, json: async () => ({}) })
    abrir()
    expect(await screen.findByTestId('descuento-error')).toHaveTextContent('No se pagó nada')
    expect(screen.getByRole('button', { name: /^Sí, le (entregué|pagué)/ })).toBeDisabled()
    vistaRespuesta = async () => vista()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await screen.findByTestId('descuento-deuda')
    expect(screen.getByRole('button', { name: /^Sí, le (entregué|pagué)/ })).toBeEnabled()
  })

  it('409 por descuento cambiado: no se pagó nada y se recalcula', async () => {
    pagoMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: { message: 'El descuento de deudas cambió', code: 'DESCUENTO_CAMBIO' } }) })
    abrir()
    await screen.findByTestId('descuento-deuda')
    vistaRespuesta = async () => vista({ descuento: 16_000, neto: 64_000 })
    fireEvent.click(screen.getByRole('button', { name: /^Sí, le (entregué|pagué)/ }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('cambió'))
    await waitFor(() => expect(screen.getByTestId('descuento-deuda')).toHaveTextContent('16.000'))
  })
})
