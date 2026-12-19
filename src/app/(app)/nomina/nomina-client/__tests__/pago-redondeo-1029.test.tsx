// @tests #1029 HU-06 parte 2 — Nómina › Pagar: la ventana pide la cuenta del redondeo al servidor, el botón dice lo entregado,
// el pago manda lo que se mostró, un 409 «cambió» no paga ni cierra, y la lista muestra lo entregado y el saldo (maquetas aprobadas).
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NominaPage from '../index'
import type { Nomina } from '../types'
import { getTodayString } from '@/lib/dates'

vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'admin-sintetico', role: 'ADMIN' } }, status: 'authenticated' }) }))
const toastOk = vi.fn()
const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { success: (...a: unknown[]) => toastOk(...a), error: (...a: unknown[]) => toastError(...a) } }))

const request = vi.fn<typeof fetch>()
const nomina: Nomina = { id: 'n1', trabajadorId: 't1', trabajador: { nombre: 'Luis Sintético', rol: 'AYUDANTE' },
  fechaInicio: '2026-12-01T05:00:00Z', fechaFin: '2026-12-15T05:00:00Z', estado: 'PENDIENTE',
  entregasAgua: 0, entregasHielo: 0, entregasBotellon: 0, comEntregasAgua: 0, comEntregasHielo: 0,
  comEntregasBotellon: 0, totalComisiones: 0, descuentoDeudas: 0, salario: 345250, total: 345250 }
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const texto = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')
let filas: Nomina[]
let saldo: number
let previaFalla: boolean
let pago: () => Response

function previa(url: string) {
  const metodo = new URL(url, 'http://x').searchParams.get('metodo')
  const objetivo = 345250 + saldo
  const redondea = metodo === 'EFECTIVO'
  const entregado = redondea ? Math.floor((objetivo + 50) / 100) * 100 : objetivo
  return json({ success: true, neto: 345250, estimado: false, redondeo: { metodo, redondea, saldoAnterior: saldo, objetivo, entregado, ajuste: entregado - 345250, saldoQueda: objetivo - entregado } })
}
const pagos = () => request.mock.calls.filter(([, o]) => o?.method === 'PUT')
const previas = () => request.mock.calls.filter(([u]) => String(u).startsWith('/api/nomina/redondeo'))

beforeEach(() => {
  filas = [nomina]
  saldo = 20
  previaFalla = false
  pago = () => json({ success: true, entregado: 345300, saldoRedondeo: -30 })
  window.history.replaceState(null, '', '/nomina')
  request.mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.startsWith('/api/nomina/redondeo')) return previaFalla ? json({ success: false, error: { message: 'x' } }, 500) : previa(url)
    if (init?.method === 'PUT') return pago()
    if (url === '/api/nomina') return json({ nominas: filas })
    return json({ trabajadores: [{ id: 't1', nombre: nomina.trabajador.nombre, rol: 'AYUDANTE' }] })
  })
  vi.stubGlobal('fetch', request)
})
afterEach(() => { cleanup(); request.mockReset(); toastOk.mockReset(); toastError.mockReset(); vi.unstubAllGlobals() })

async function abrirPago() {
  render(<NominaPage />)
  await screen.findByRole('button', { name: nomina.trabajador.nombre })
  fireEvent.click(screen.getByRole('button', { name: /Pagar/ }))
  const modal = screen.getByRole('dialog')
  // #1264: la fecha efectiva es obligatoria (vacía al abrir); el pago de hoy se registra con la fecha de hoy.
  fireEvent.change(within(modal).getByTestId('nomina-fecha-pago'), { target: { value: getTodayString() } })
  return modal
}

describe('#1029 HU-06 parte 2 — Nómina › Pagar con redondeo', () => {
  it('efectivo: muestra la cuenta, el egreso y «Sí, pagar» con lo entregado; manda lo que se mostró', async () => {
    const modal = await abrirPago()
    expect(within(modal).getByTestId('nomina-redondeo-cargando')).toHaveTextContent('Calculando saldo de redondeo…')
    expect(within(modal).getByTestId('nomina-confirmar-pago')).toBeDisabled()
    expect(await within(modal).findByTestId('redondeo-entregado')).toHaveTextContent('345.300')
    expect(texto(within(modal).getByTestId('redondeo-cuenta'))).toContain('A su favor del pago anterior+ $ 20')
    expect(texto(within(modal).getByTestId('redondeo-leyenda'))).toBe('Se pagaron $ 30 de más; se descuentan de su próximo pago')
    expect(texto(within(modal).getByTestId('nomina-medio-efecto'))).toBe(`Se registrará un egreso de $ 345.300 en la caja del cierre del ${getTodayString()}.`)
    expect(texto(within(modal).getByTestId('nomina-confirmar-pago'))).toBe('Sí, pagar $ 345.300')
    fireEvent.click(within(modal).getByTestId('nomina-confirmar-pago'))
    await waitFor(() => expect(toastOk).toHaveBeenCalled())
    expect(JSON.parse(String(pagos()[0][1]?.body))).toEqual({ action: 'PAGAR', metodo: 'EFECTIVO', fueraDeCaja: false, fechaPago: getTodayString(), saldoEsperado: 20, entregadoEsperado: 345300 })
    const aviso = String(toastOk.mock.calls[0][0]).replace(/\s/g, ' ')
    expect(aviso).toContain('Nómina pagada: $ 345.300 en efectivo')
    expect(aviso).toContain('Se pagaron $ 30 de más; se descuentan de su próximo pago')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('Nequi: vuelve a pedir la cuenta, paga exacto con el saldo aplicado y no baja la caja', async () => {
    pago = () => json({ success: true, entregado: 345270, saldoRedondeo: 0 })
    const modal = await abrirPago()
    await within(modal).findByTestId('redondeo-entregado')
    fireEvent.change(within(modal).getByTestId('nomina-medio-pago'), { target: { value: 'NEQUI' } })
    await waitFor(() => expect(texto(within(modal).getByTestId('nomina-confirmar-pago'))).toBe('Sí, pagar $ 345.270'))
    expect(previas().at(-1)?.[0]).toBe('/api/nomina/redondeo?nominaId=n1&metodo=NEQUI')
    expect(texto(within(modal).getByTestId('redondeo-cuenta'))).toContain('Se paga exacto por Nequi')
    expect(within(modal).getByTestId('redondeo-cero')).toHaveTextContent('Saldo de redondeo en cero')
    expect(within(modal).getByTestId('nomina-medio-efecto')).toHaveTextContent('no baja el efectivo de la caja')
    fireEvent.click(within(modal).getByTestId('nomina-confirmar-pago'))
    await waitFor(() => expect(pagos()).toHaveLength(1))
    expect(JSON.parse(String(pagos()[0][1]?.body))).toMatchObject({ metodo: 'NEQUI', fueraDeCaja: false, saldoEsperado: 20, entregadoEsperado: 345270 })
  })

  it('por fuera de la caja también redondea y lo dice', async () => {
    const modal = await abrirPago()
    await within(modal).findByTestId('redondeo-entregado')
    fireEvent.change(within(modal).getByTestId('nomina-medio-pago'), { target: { value: 'FUERA_DE_CAJA' } })
    await waitFor(() => expect(previas().at(-1)?.[0]).toBe('/api/nomina/redondeo?nominaId=n1&metodo=EFECTIVO'))
    expect(await within(modal).findByTestId('redondeo-entregado')).toHaveTextContent('345.300')
    expect(within(modal).getByTestId('redondeo-cuenta')).toHaveTextContent('No resta de la caja del cierre; el saldo de redondeo se ajusta igual.')
    fireEvent.click(within(modal).getByTestId('nomina-confirmar-pago'))
    await waitFor(() => expect(pagos()).toHaveLength(1))
    expect(JSON.parse(String(pagos()[0][1]?.body))).toMatchObject({ metodo: 'EFECTIVO', fueraDeCaja: true, entregadoEsperado: 345300 })
  })

  it('si no se pudo calcular no deja pagar; Reintentar vuelve a pedirla', async () => {
    previaFalla = true
    const modal = await abrirPago()
    expect(await within(modal).findByTestId('nomina-redondeo-error')).toHaveTextContent('No se pudo calcular el saldo de redondeo. No se pagó nada.')
    expect(within(modal).getByTestId('nomina-confirmar-pago')).toBeDisabled()
    previaFalla = false
    fireEvent.click(within(modal).getByRole('button', { name: 'Reintentar' }))
    expect(await within(modal).findByTestId('redondeo-entregado')).toHaveTextContent('345.300')
    expect(pagos()).toHaveLength(0)
  })

  it('409 «cambió»: no paga, avisa con la cifra nueva, recalcula y la ventana sigue abierta', async () => {
    pago = () => json({ success: false, error: { message: 'cambió', code: 'SALDO_REDONDEO_CAMBIO', impacto: { total: 345250, saldo: -60, entregado: 345200 } } }, 409)
    const modal = await abrirPago()
    await within(modal).findByTestId('redondeo-entregado')
    saldo = -60
    fireEvent.click(within(modal).getByTestId('nomina-confirmar-pago'))
    expect(await within(modal).findByTestId('nomina-pago-error')).toHaveTextContent('No se pagó nada.')
    expect(texto(within(modal).getByTestId('nomina-pago-error'))).toContain('Ahora se entregan $ 345.200.')
    await waitFor(() => expect(texto(within(modal).getByTestId('nomina-confirmar-pago'))).toBe('Sí, pagar $ 345.200'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(toastOk).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('la lista muestra lo entregado y el saldo antes y después de una nómina pagada; las anteriores al cambio no', async () => {
    filas = [
      { ...nomina, estado: 'PAGADA', redondeo: { entregado: 345300, antes: 20, despues: -30 } },
      { ...nomina, id: 'n0', estado: 'PAGADA', redondeo: null },
    ]
    render(<NominaPage />)
    const chips = await screen.findAllByTestId('nomina-redondeo-chips')
    expect(chips).toHaveLength(1)
    expect(texto(chips[0])).toBe('Entregado $ 345.300+$ 20 del pago anterior−$ 30 para su próximo pago')
  })
})
