import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { todayStringBogota } from '@/lib/dates'
import { RegistrarComisionNomina } from '../registrar-comision'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const responder = (status: number, json: unknown) => Promise.resolve({ status, ok: status < 400, json: async () => json })
const dia = todayStringBogota()
const fila = { trabajadorId: 'repartidor-qa', nombre: 'Repartidor sintético', total: 5000, pagado: 0, pendiente: 5000, revisiones: [] }

describe('#1264 · segunda entrada al pago canónico de comisión', () => {
  const fetchMock = vi.fn()
  beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
  afterEach(() => vi.unstubAllGlobals())

  it('abre el mismo modal, conserva nota/fecha/medio y refresca el mismo pago en vez de generar liquidación', async () => {
    const onPagado = vi.fn()
    let pagado = false
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.startsWith('/api/nomina/dia?')) return responder(200, { fecha: dia, diaCerrado: false, repartidores: [pagado ? { ...fila, pagado: 5000, pendiente: 0 } : fila] })
      if (url.startsWith('/api/nomina/dia/descuento?')) return responder(200, {
        descuento: 0, neto: 5000, vencidoSinCobrar: 0, autorizacion: null, sinAutorizacionConDeuda: false,
        redondeo: { redondea: false, saldoAnterior: 0, objetivo: 5000, entregado: 5000, ajuste: 0, saldoQueda: 0 },
      })
      if (url === '/api/nomina/dia/pagar' && init?.method === 'POST') {
        pagado = true
        return responder(201, { pago: { monto: 5000, entregado: 5000, metodo: 'NEQUI', fechaPagoReal: dia } })
      }
      throw new Error('Ruta inesperada: ' + url)
    })
    render(<RegistrarComisionNomina onPagado={onPagado} />)
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Registrar comisión' }))
    fireEvent.click(await screen.findByTestId('comision-medio-repartidor-qa-NEQUI'))
    fireEvent.click(screen.getByTestId('pagar-comision-repartidor-qa'))
    expect(await screen.findByTestId('confirmar-pago-comision')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('comision-observacion'), { target: { value: ' Nota interna de prueba ' } })
    const confirmar = await screen.findByRole('button', { name: /^Sí, le pagué/ })
    await waitFor(() => expect(confirmar).toBeEnabled())
    fireEvent.click(confirmar)
    // onPagado precede al efecto de React que vuelve a consultar el día.
    // Esperar el resultado visible prueba la actualización, no el calendario del scheduler.
    expect(await screen.findByTestId('comision-pagado')).toHaveTextContent(/Pagado/)
    expect(screen.queryByTestId('pagar-comision-repartidor-qa')).not.toBeInTheDocument()
    expect(onPagado).toHaveBeenCalledTimes(1)
    const pagos = fetchMock.mock.calls.filter(([url]) => url === '/api/nomina/dia/pagar')
    expect(pagos).toHaveLength(1)
    expect(JSON.parse(pagos[0][1].body)).toMatchObject({
      trabajadorId: fila.trabajadorId, fecha: dia, fechaPagoReal: dia, metodo: 'NEQUI', concepto: 'REPARTO',
      observacion: 'Nota interna de prueba', offlineId: expect.stringMatching(/^cp-/),
    })
    expect(fetchMock.mock.calls.filter(([url]) => url.startsWith('/api/nomina/dia?'))).toHaveLength(2)
  })

  it('en cierre no elegible solo permite consulta aunque la fila tenga comisión pendiente', async () => {
    fetchMock.mockImplementation(() => responder(200, { fecha: dia, diaCerrado: true, repartidores: [fila] }))
    render(<RegistrarComisionNomina onPagado={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Registrar comisión' }))
    expect(await screen.findByText(/Ese día de trabajo está cerrado/)).toBeInTheDocument()
    expect(screen.queryByTestId('pagar-comision-repartidor-qa')).toBeNull()
  })

  it('no reutiliza filas de una respuesta que no corresponde a la fecha seleccionada', async () => {
    fetchMock.mockImplementation(() => responder(200, { fecha: '2026-01-01', diaCerrado: false, repartidores: [fila] }))
    render(<RegistrarComisionNomina onPagado={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Registrar comisión' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no corresponde al día elegido')
    expect(screen.queryByTestId('pagar-comision-repartidor-qa')).toBeNull()
  })
})
