// @tests #353 — tarjeta del pedido del repartidor: el botellón del cliente se recoge sobre su pedido.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const fetchResilient = vi.fn()
vi.mock('@/lib/fetch-resilient', () => ({ fetchResilient: (...a: unknown[]) => fetchResilient(...a) }))
const toastInfo = vi.fn()
vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: (...a: unknown[]) => toastInfo(...a), error: vi.fn() } }))

import { RecogidaBotellon, type RecogidaBotellonProps } from '../recogida-botellon'

const PEDIDO = { id: 'p1', numero: 41, cliente: 'Doña Marta', botellones: 2, estadoEntrega: 'EN_RUTA', recogerBotellon: true, precioBotellon: 10_000 }

function pintar(over: Partial<RecogidaBotellonProps> = {}) {
  const onRegistrada = vi.fn()
  const props: RecogidaBotellonProps = { embarqueId: 'e1', userId:'actor-qa', enRuta: true, pedido: PEDIDO, recogida: null, pendienteEnvio: false, onRegistrada, ...over }
  const r = render(<RecogidaBotellon {...props} />)
  return { onRegistrada, ...r }
}

beforeEach(() => {
  vi.clearAllMocks()
  fetchResilient.mockResolvedValue({ status: 'ok', statusCode: 201, data: { movimiento: { id: 'm1' } } })
})

describe('RecogidaBotellon (#353)', () => {
  it('sin botellón o con el pedido cerrado no muestra nada', () => {
    const { container } = pintar({ pedido: { ...PEDIDO, botellones: 0 } })
    expect(container.textContent).toBe('')
    const entregado = pintar({ pedido: { ...PEDIDO, estadoEntrega: 'ENTREGADO' } })
    expect(entregado.container.textContent).toBe('')
  })

  it('pide confirmar antes de registrar y manda la recogida sobre el pedido', async () => {
    const { onRegistrada } = pintar()
    expect(screen.getByText('Botellón por recoger')).toBeTruthy()
    fireEvent.click(screen.getByTestId('btn-recoger-p1'))
    expect(fetchResilient).not.toHaveBeenCalled()
    expect(screen.getByTestId('recogida-confirmar-p1').textContent).toContain('Confirmar')
    expect(screen.getByText(/2 botellones vacíos de Doña Marta/)).toBeTruthy()
    fireEvent.click(screen.getByTestId('recogida-confirmar-p1'))
    await waitFor(() => expect(fetchResilient).toHaveBeenCalledTimes(1))
    const [url, opts] = fetchResilient.mock.calls[0] as [string, { method: string; body: Record<string, unknown> }]
    expect(url).toBe('/api/embarques/e1/botellones')
    expect(opts.method).toBe('POST')
    expect(opts).toMatchObject({ownerId:'actor-qa',onlineOnly:false})
    expect(opts.body).toMatchObject({ accion: 'RECOGIDA', pedidoId: 'p1', cantidad: 2 })
    expect(typeof opts.body.offlineId).toBe('string')
    await waitFor(() => expect(onRegistrada).toHaveBeenCalledWith({ pedidoId: 'p1', offline: false }))
  })

  it('cancelar no registra nada', () => {
    pintar()
    fireEvent.click(screen.getByTestId('btn-recoger-p1'))
    fireEvent.click(screen.getByText('Cancelar'))
    expect(fetchResilient).not.toHaveBeenCalled()
    expect(screen.getByTestId('btn-recoger-p1')).toBeTruthy()
  })

  it('sin señal la recogida queda guardada para enviar', async () => {
    fetchResilient.mockResolvedValue({ status: 'offline', localId: 'x', reason: 'network' })
    const { onRegistrada } = pintar()
    fireEvent.click(screen.getByTestId('btn-recoger-p1'))
    fireEvent.click(screen.getByTestId('recogida-confirmar-p1'))
    await waitFor(() => expect(onRegistrada).toHaveBeenCalledWith({ pedidoId: 'p1', offline: true }))
    expect(toastInfo).toHaveBeenCalled()
  })

  it('si el servidor la rechaza, muestra el motivo y deja intentar de nuevo', async () => {
    fetchResilient.mockResolvedValue({ status: 'error', statusCode: 409, error: 'Ese pedido ya tiene su botellón recogido. No se registró otra vez.' })
    const { onRegistrada } = pintar()
    fireEvent.click(screen.getByTestId('btn-recoger-p1'))
    fireEvent.click(screen.getByTestId('recogida-confirmar-p1'))
    await waitFor(() => expect(screen.getByTestId('recogida-error-p1').textContent).toContain('ya tiene su botellón recogido'))
    expect(onRegistrada).not.toHaveBeenCalled()
    expect(screen.getByTestId('recogida-confirmar-p1')).toBeTruthy()
  })

  it('mientras guarda, el botón no se puede tocar otra vez', async () => {
    let soltar: (v: unknown) => void = () => {}
    fetchResilient.mockReturnValue(new Promise((r) => { soltar = r }))
    pintar()
    fireEvent.click(screen.getByTestId('btn-recoger-p1'))
    const confirmar = screen.getByTestId('recogida-confirmar-p1') as HTMLButtonElement
    fireEvent.click(confirmar)
    await waitFor(() => expect(confirmar.textContent).toContain('Guardando'))
    expect(confirmar.disabled).toBe(true)
    fireEvent.click(confirmar)
    expect(fetchResilient).toHaveBeenCalledTimes(1)
    soltar({ status: 'ok', statusCode: 201, data: { movimiento: { id: 'm1' } } })
    await waitFor(() => expect(screen.queryByTestId('recogida-confirmar-p1')).toBeNull())
  })

  it('recogido en este embarque: muestra que está en la planta y a qué hora (Bogotá)', () => {
    pintar({ recogida: { recogidoAt: '2026-12-22T19:05:00.000Z', enEsteEmbarque: true } })
    const badge = screen.getByTestId('botellon-en-planta-p1')
    expect(badge.textContent).toContain('Botellón en la planta · recogido 14:05')
    expect(screen.getByText('Se entrega lleno con este mismo pedido, en este u otro embarque.')).toBeTruthy()
    expect(screen.queryByTestId('btn-recoger-p1')).toBeNull()
  })

  it('recogido en un embarque anterior: no pide recogerlo otra vez', () => {
    pintar({ recogida: { recogidoAt: '2026-12-20T15:00:00.000Z', enEsteEmbarque: false } })
    expect(screen.queryByTestId('btn-recoger-p1')).toBeNull()
    expect(screen.getByTestId('botellon-lleno-p1').textContent).toContain('Vacío recogido el')
  })

  it('pendiente de enviar: no deja registrarla dos veces', () => {
    pintar({ pendienteEnvio: true })
    expect(screen.getByTestId('botellon-recogida-pendiente-p1')).toBeTruthy()
    expect(screen.queryByTestId('btn-recoger-p1')).toBeNull()
  })

  it('sin la marca de recogida de la oficina no hay botellón por recoger (ya está en la planta)', () => {
    const { container } = pintar({ pedido: { ...PEDIDO, recogerBotellon: false } })
    expect(container.textContent).toBe('')
  })

  it('muestra el precio que fijó la oficina, sin opción de cambiarlo', () => {
    pintar({ userRole: 'ADMIN' })
    const precio = screen.getByTestId('recogida-precio-p1').textContent ?? ''
    expect(precio).toContain('Precio fijado por la oficina')
    expect(precio).toMatch(/10\.000/)
    expect(precio).toContain('Registrar la recogida no cambia el precio.')
    expect(screen.queryByRole('spinbutton')).toBeNull()
  })

  it('con precios ocultos al repartidor no muestra el valor', () => {
    pintar({ preciosOcultos: true })
    const precio = screen.getByTestId('recogida-precio-p1').textContent ?? ''
    expect(precio).not.toMatch(/10\.000/)
    expect(precio).toContain('Registrar la recogida no cambia el precio.')
  })

  it('antes de salir a ruta no deja registrar la recogida', () => {
    pintar({ enRuta: false })
    expect(screen.getByText('Botellón por recoger')).toBeTruthy()
    expect(screen.queryByTestId('btn-recoger-p1')).toBeNull()
  })
})
