// @tests #1029 HU-06 — el efectivo se entrega redondeado a la centena y cada pago dice qué pasa con la diferencia.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { ComisionesRepartidores } from '../comisiones-repartidores'
import { formatCurrency } from '@/lib/utils'
import { todayStringBogota } from '@/lib/dates'
import type { RedondeoTrabajadorDia } from '@/lib/redondeo-pago'

const toastOk = vi.fn()
vi.mock('sonner', () => ({ toast: { success: (...a: unknown[]) => toastOk(...a), error: vi.fn() } }))

const pagoMock = vi.fn()
const vistaUrls: string[] = []
let redondeoVista: Record<string, unknown> = {}
// toHaveTextContent normaliza el espacio duro del formato de moneda; la cifra esperada también.
const $ = (n: number) => formatCurrency(n).replace(/\s/g, ' ')
// Caso de las maquetas: Carlos tiene $40 a su favor y hoy su comisión es $2.020.
const carlos: { trabajadorId: string; nombre: string; total: number; pagado: number; pendiente: number; redondeo: RedondeoTrabajadorDia } = {
  trabajadorId: 'c1', nombre: 'Carlos Ruiz', total: 2020, pagado: 0, pendiente: 2020, redondeo: { saldoActual: 40, entregado: 0, ultimo: null } }

beforeEach(() => {
  vi.clearAllMocks()
  vistaUrls.length = 0
  redondeoVista = { redondea: true, saldoAnterior: 40, objetivo: 2060, entregado: 2100, ajuste: 80, saldoQueda: -40 }
  vi.stubGlobal('fetch', (url: unknown, init?: unknown) => {
    if (String(url).includes('/api/nomina/dia/descuento')) {
      vistaUrls.push(String(url))
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true, bruto: 2020, descuento: 0, neto: 2020, vencidoSinCobrar: 0,
        autorizacion: null, sinAutorizacionConDeuda: false, redondeo: redondeoVista }) })
    }
    return pagoMock(url, init)
  })
})

const montar = (r = carlos, onPagado = vi.fn()) => {
  render(<ComisionesRepartidores fecha="2026-12-15" repartidores={[r]} puedePagar diaCerrado={false} onPagado={onPagado} />)
  return { onPagado }
}

describe('#1029 HU-06 redondeo del pago de comisión', () => {
  it('la fila muestra el saldo a favor y el botón con lo que se entrega redondeado', () => {
    montar()
    expect(screen.getByTestId('comision-saldo')).toHaveTextContent(`+${$(40)} a su favor del pago anterior`)
    expect(screen.getByTestId('pagar-comision-c1')).toHaveTextContent(`Pagar ${$(2100)}`)
    expect(screen.getByTestId('comision-redondeo-c1')).toHaveTextContent(`Comisión ${$(2020)} + ${$(40)} a su favor, redondeado a ${$(2100)}`)
  })

  it('por Nequi se paga exacto con el saldo aplicado y no se redondea', () => {
    montar()
    fireEvent.change(screen.getByTestId('comision-medio-select-c1'), { target: { value: 'NEQUI' } })
    expect(screen.getByTestId('pagar-comision-c1')).toHaveTextContent(`Pagar ${$(2060)} por Nequi`)
    expect(screen.getByTestId('comision-redondeo-c1')).toHaveTextContent('exacto por Nequi')
  })

  it('sin saldo y con un monto redondo no muestra etiqueta ni cuenta', () => {
    montar({ ...carlos, total: 3000, pendiente: 3000, redondeo: { saldoActual: 0, entregado: 0, ultimo: null } })
    expect(screen.queryByTestId('comision-saldo')).toBeNull()
    expect(screen.queryByTestId('comision-redondeo-c1')).toBeNull()
    expect(screen.getByTestId('pagar-comision-c1')).toHaveTextContent(`Pagar ${$(3000)}`)
  })

  it('la confirmación explica la cuenta, envía saldo y entrega esperados y el mensaje dice qué pasa con la diferencia', async () => {
    pagoMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ pago: { monto: 2020, descuentoDeuda: 0, ajusteRedondeo: 80, entregado: 2100, metodo: 'EFECTIVO', fechaPagoReal: todayStringBogota() }, saldoRedondeo: -40 }) })
    const { onPagado } = montar()
    fireEvent.click(screen.getByTestId('pagar-comision-c1'))
    const cuenta = await screen.findByTestId('redondeo-cuenta')
    expect(vistaUrls[0]).toContain('metodo=EFECTIVO')
    expect(cuenta).toHaveTextContent('A su favor del pago anterior')
    expect(cuenta).toHaveTextContent(`Le toca exacto${$(2060)}`)
    expect(screen.getByTestId('redondeo-entregado')).toHaveTextContent($(2100))
    expect(screen.getByTestId('redondeo-leyenda')).toHaveTextContent(`Se pagaron ${$(40)} de más; se descuentan de su próximo pago`)
    expect(cuenta).toHaveTextContent('No hay monedas de $50')
    fireEvent.click(screen.getByRole('button', { name: `Sí, le entregué ${formatCurrency(2100)}` }))
    await waitFor(() => expect(onPagado).toHaveBeenCalled())
    expect(JSON.parse(pagoMock.mock.calls[0][1].body)).toMatchObject({ montoEsperado: 2020, saldoEsperado: 40, entregadoEsperado: 2100, metodo: 'EFECTIVO' })
    expect(toastOk).toHaveBeenCalledWith(`Pago registrado: ${formatCurrency(2100)} en efectivo a Carlos Ruiz. Se pagaron ${formatCurrency(40)} de más; se descuentan de su próximo pago.`)
  })

  it('una respuesta con otra entrega no se presenta como pago confirmado', async () => {
    pagoMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ pago: { monto: 2020, entregado: 2000, metodo: 'EFECTIVO', fechaPagoReal: todayStringBogota() }, saldoRedondeo: 60 }) })
    const { onPagado } = montar()
    fireEvent.click(screen.getByTestId('pagar-comision-c1'))
    fireEvent.click(await screen.findByRole('button', { name: `Sí, le entregué ${formatCurrency(2100)}` }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No pudimos comprobar'))
    expect(onPagado).not.toHaveBeenCalled()
  })

  it('si el saldo cambió (409) no se pagó nada, muestra lo nuevo y recalcula', async () => {
    pagoMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ success: false, error: { message: 'x', code: 'SALDO_REDONDEO_CAMBIO', impacto: { saldo: -20, entregado: 2000, pendiente: 2020 } } }) })
    const { onPagado } = montar()
    fireEvent.click(screen.getByTestId('pagar-comision-c1'))
    fireEvent.click(await screen.findByRole('button', { name: `Sí, le entregué ${formatCurrency(2100)}` }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(`El saldo de Carlos Ruiz cambió mientras mirabas la pantalla (se registró otro pago). No se pagó nada. Ahora se entregan ${$(2000)}.`))
    expect(onPagado).toHaveBeenCalled()
    await waitFor(() => expect(vistaUrls).toHaveLength(2))
  })

  it('mientras calcula o si falla el cálculo no deja confirmar', async () => {
    redondeoVista = { redondea: true }
    montar()
    fireEvent.click(screen.getByTestId('pagar-comision-c1'))
    expect(await screen.findByTestId('descuento-error')).toHaveTextContent('saldo de redondeo')
    expect(screen.getByRole('button', { name: /^Sí, le entregué/ })).toBeDisabled()
  })

  it('después de pagar la fila dice lo entregado, lo aplicado y lo que queda para el próximo pago', () => {
    montar({ ...carlos, pagado: 2020, pendiente: 0, redondeo: { saldoActual: -40, entregado: 2100, ultimo: { antes: 40, despues: -40 } } })
    expect(screen.getByTestId('comision-pagado')).toHaveTextContent(`Pagado ${$(2020)} · entregado ${$(2100)}`)
    expect(screen.getByTestId('comision-saldo-aplicado')).toHaveTextContent(`+${$(40)} del pago anterior`)
    expect(screen.getByTestId('comision-saldo-queda')).toHaveTextContent(`−${$(40)} para su próximo pago`)
    expect(screen.queryByTestId('comision-saldo')).toBeNull()
  })
})
