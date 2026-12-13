// #1203: el diálogo de la oficina muestra cómo se reparte el dinero entre las deudas del cliente.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { RegistrarEntregaDialog } from '../registrar-entrega-dialog'
import type { PedidoParaEntrega } from '../logica'
import { cargarDeudasCliente } from '../cargar-deudas-cliente'

vi.mock('../cargar-deudas-cliente', () => ({ cargarDeudasCliente: vi.fn() }))
const cargar = vi.mocked(cargarDeudasCliente)

const PEDIDO: PedidoParaEntrega = {
  id: 'hoy', numero: 2100, canal: 'DOMICILIO', clienteId: 'c1', nombreCliente: 'Cliente QA',
  total: 23000, totalPagado: 0, entregadoPorId: 'r1',
  items: [{ producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 0 }],
}
const deuda = (id: string, numero: number, fecha: string, saldo: number) => ({ id, numero, fecha, total: saldo, totalPagado: 0, saldo, exigible: saldo, factura: null })
const DEUDAS = {
  anteriores: [deuda('a1', 1001, '2026-12-02T05:00:00.000Z', 20000), deuda('a2', 1050, '2026-12-06T05:00:00.000Z', 15000)],
  posteriores: [],
}
const abrir = (pedido: PedidoParaEntrega = PEDIDO) =>
  render(<RegistrarEntregaDialog pedido={pedido} repartidores={[{ id: 'r1', nombre: 'Andrés' }]} onClose={vi.fn()} onRegistrado={vi.fn()} />)
const listo = () => waitFor(() => expect(screen.queryByTestId('re-deudas-cargando')).toBeNull())
const completa = () => fireEvent.click(screen.getByTestId('alcance-todo'))
const recibir = (monto: string) => {
  fireEvent.change(screen.getByLabelText('Monto recibido'), { target: { value: monto } })
  fireEvent.click(screen.getByTestId('recibio-oficina'))
}

beforeEach(() => { cargar.mockReset() })

describe('#1203 RegistrarEntregaDialog con otras deudas', () => {
  it('caso A: muestra el reparto del más antiguo al de hoy y pide la promesa del pedido de hoy', async () => {
    cargar.mockResolvedValue(DEUDAS)
    abrir()
    await listo()
    expect(cargar).toHaveBeenCalledWith('c1', 'hoy')
    completa()
    recibir('23000')
    const reparto = screen.getByTestId('re-reparto')
    expect(reparto).toHaveTextContent('Paga deudas viejas$23.000')
    expect(reparto).toHaveTextContent('Queda debiendo$35.000')
    expect(screen.getByTestId('re-reparto-1001')).toHaveTextContent('Pagado · $20.000')
    expect(screen.getByTestId('re-reparto-1050')).toHaveTextContent('Quedan $12.000')
    expect(screen.getByTestId('re-reparto-2100')).toHaveTextContent('No alcanza el dinero para el pedido de hoy')
    expect(screen.queryByTestId('re-recibido')).toBeNull()
    expect(screen.getByText(/Quedan debiendo \$23\.000/)).toBeInTheDocument()
    expect(screen.getByLabelText(/Hasta cuándo promete pagar/)).toBeInTheDocument()
  })

  it('caso B: sobran $12.000 y quedan como saldo a favor; el resumen lo dice', async () => {
    cargar.mockResolvedValue(DEUDAS)
    abrir()
    await listo()
    completa()
    recibir('70000')
    expect(screen.getByTestId('re-reparto')).toHaveTextContent('Paga todo lo que debe$58.000')
    expect(screen.getByTestId('re-saldo-favor')).toHaveTextContent('Sobran $12.000')
    expect(screen.queryByLabelText(/Hasta cuándo promete pagar/)).toBeNull()
    fireEvent.click(screen.getByTestId('re-revisar'))
    const resumen = screen.getByTestId('re-resumen')
    expect(resumen).toHaveTextContent('$20.000 al pedido #1001, $15.000 al pedido #1050, $23.000 a este pedido.')
    expect(resumen).toHaveTextContent('Sobran $12.000: quedan como saldo a favor de Cliente QA.')
  })

  it('caso C: sin dinero no hay reparto; solo el pedido de hoy fiado y lo que ya debía', async () => {
    cargar.mockResolvedValue(DEUDAS)
    abrir()
    await listo()
    completa()
    expect(screen.queryByTestId('re-reparto')).toBeNull()
    expect(screen.getByText(/Quedan debiendo \$23\.000/)).toBeInTheDocument()
    expect(screen.getByTestId('re-ya-debia')).toHaveTextContent('Ya debía $35.000 de otros pedidos')
  })

  it('si no se pueden leer las deudas, no deja revisar y permite intentarlo de nuevo', async () => {
    cargar.mockRejectedValueOnce(new Error('caída')).mockResolvedValueOnce(DEUDAS)
    abrir()
    expect(await screen.findByTestId('re-deudas-error')).toBeInTheDocument()
    completa()
    fireEvent.click(screen.getByTestId('re-revisar'))
    expect(screen.queryByTestId('re-resumen')).toBeNull()
    expect(screen.getByText('Primero hay que consultar las otras deudas del cliente.')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('re-deudas-reintentar'))
    await listo()
    expect(screen.queryByTestId('re-deudas-error')).toBeNull()
    expect(cargar).toHaveBeenCalledTimes(2)
  })

  it('venta sin cliente registrado: no consulta deudas', async () => {
    abrir({ ...PEDIDO, clienteId: 'CONSUMIDOR_FINAL' })
    expect(screen.queryByTestId('re-deudas-cargando')).toBeNull()
    expect(cargar).not.toHaveBeenCalled()
  })
})
