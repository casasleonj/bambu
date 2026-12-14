// @tests #1243 — pantalla y aviso final del pago que abona primero los fiados más antiguos (maqueta aprobada 14-dic-2026).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { CobroFiadosReparto, CobroFiadosConflicto } from '../cobro-fiados-reparto'
import { WorkspaceDinero } from '../workspace-dinero'
import { textoAvisoCobroFiados, fechaCortaFiado } from '../cobro-aviso'
import type { RepartoFiadosPreviewDTO } from '@/modules/pedidos/application/dto'
import { formatImportePedido as importe } from '@/lib/precio-formato'

const plata = (s: string | null) => (s ?? '').replace(/\s/g, '')
const reparto = (over: Partial<RepartoFiadosPreviewDTO> = {}): RepartoFiadosPreviewDTO => ({
  anteriores: [{ pedidoId: 'p1832', numero: 1832, fecha: '2026-12-03T17:00:00.000Z', montoAplicado: 23000, saldoRestante: 0 }],
  alPedido: 0, saldoPedido: 23000, sobrante: 0, deudaAntes: 23000, deudaDespues: 23000, version: 'v1', ...over,
})

describe('#1243 — recuadro del reparto', () => {
  it('caso real: paga #1832 (3 dic), la venta queda por cobrar y la deuda no sube', () => {
    render(<CobroFiadosReparto reparto={reparto()} clienteNombre="Doña Rosa" entregaDespues={null} repartidorNombre={null} />)
    expect(screen.getByText('Este pago abona primero lo más antiguo')).toBeTruthy()
    const fila = screen.getByTestId('reparto-fiado')
    expect(fila.textContent).toContain('#1832 · 3 dic')
    expect(within(fila).getByText('Queda pagado')).toBeTruthy()
    expect(plata(screen.getByTestId('reparto-pedido-nuevo').textContent)).toContain(plata(`Queda por cobrar ${importe(23000)}`))
    expect(screen.getByText('Deuda de Doña Rosa antes')).toBeTruthy()
    expect(plata(screen.getByTestId('reparto-deuda-despues').textContent)).toBe(plata(importe(23000)))
    expect(screen.queryByTestId('reparto-saldo-favor')).toBeNull()
  })

  it('abono parcial: «Sigue debiendo»; con sobrante: «Saldo a favor»', () => {
    const { rerender } = render(<CobroFiadosReparto reparto={reparto({ anteriores: [{ pedidoId: 'p', numero: 1832, fecha: '2026-12-03T17:00:00.000Z', montoAplicado: 10000, saldoRestante: 13000 }] })}
      clienteNombre="Doña Rosa" entregaDespues={null} repartidorNombre={null} />)
    expect(plata(screen.getByTestId('reparto-fiado').textContent)).toContain(plata(`Sigue debiendo ${importe(13000)}`))
    rerender(<CobroFiadosReparto reparto={reparto({ alPedido: 23000, saldoPedido: 0, sobrante: 4000 })}
      clienteNombre="Doña Rosa" entregaDespues={null} repartidorNombre={null} />)
    expect(plata(screen.getByTestId('reparto-saldo-favor').textContent)).toContain(plata(importe(4000)))
    expect(within(screen.getByTestId('reparto-pedido-nuevo')).getByText('Queda pagado')).toBeTruthy()
  })

  it('pagado por adelantado: «Sale a ruta por cobrar» y aviso para el repartidor', () => {
    render(<CobroFiadosReparto reparto={reparto()} clienteNombre="Doña Rosa" entregaDespues="entrega mañana" repartidorNombre={null} />)
    expect(screen.getByTestId('reparto-pedido-nuevo').textContent).toContain('Este pedido (entrega mañana)')
    expect(plata(screen.getByTestId('reparto-pedido-nuevo').textContent)).toContain(plata(`Sale a ruta por cobrar ${importe(23000)}`))
    expect(screen.getByText('El repartidor verá este pedido «por cobrar», no «pagado por adelantado».')).toBeTruthy()
  })

  it('venta en ruta: quién recibió el dinero; deuda que no sube → sin promesa, deuda que sube → promesa', () => {
    const { rerender } = render(<CobroFiadosReparto reparto={reparto()} clienteNombre="Doña Rosa" entregaDespues={null} repartidorNombre="Carlos" />)
    expect(screen.getByText('Recibió el dinero: Carlos (repartidor).')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('No se pide promesa de pago')
    rerender(<CobroFiadosReparto reparto={reparto({ deudaDespues: 36000 })} clienteNombre="Doña Rosa" entregaDespues={null} repartidorNombre="Carlos" />)
    expect(plata(screen.getByRole('status').textContent)).toContain(plata(`sube ${importe(13000)}`))
  })

  it('conflicto: aviso con «Ver reparto nuevo»', () => {
    const onVer = vi.fn()
    render(<CobroFiadosConflicto clienteNombre="Doña Rosa" onVer={onVer} />)
    expect(screen.getByRole('alert').textContent).toContain('Otro usuario registró un cobro de Doña Rosa mientras creabas el pedido.')
    fireEvent.click(screen.getByText('Ver reparto nuevo'))
    expect(onVer).toHaveBeenCalled()
  })

  it('WorkspaceDinero: con reparto el «Saldo pendiente» es el del pedido nuevo; sin reparto, el de siempre', () => {
    const props = { total: 23000, saldoProyectado: 0, pagos: [{ metodo: 'EFECTIVO' as const, monto: 23000 }], pagoCompleto: null,
      esAnonima: false, onPagarCompleto: vi.fn(), onSetPagos: vi.fn() }
    const { rerender } = render(<WorkspaceDinero {...props} />)
    expect(screen.getByTestId('dinero-saldo').textContent).toBe('Pagado')
    rerender(<WorkspaceDinero {...props} saldoTrasReparto={23000}><span data-testid="hijo">recuadro</span></WorkspaceDinero>)
    expect(plata(screen.getByTestId('dinero-saldo').textContent)).toBe(plata(importe(23000)))
    expect(screen.getByTestId('hijo')).toBeTruthy()
  })
})

describe('#1243 — aviso final', () => {
  const cobro = { pagados: [{ pedidoId: 'p', numero: 1832, fecha: '2026-12-03T17:00:00.000Z', montoAplicado: 23000, saldoRestante: 0 }],
    montoRecibido: 23000, alPedidoNuevo: 0, saldoPedidoNuevo: 23000, saldoFavorAcreditado: 0 }

  it('texto aprobado de la maqueta', () => {
    const r = textoAvisoCobroFiados(1894, cobro, { esVenta: true, pagos: [{ metodo: 'EFECTIVO', monto: 23000 }], caja: { recibido: 23000, cambio: 0 } })
    expect(r.titulo).toBe('Venta guardada · #1894')
    expect(plata(r.detalle)).toBe(plata('Recibido $23.000 en efectivo · Cambio $0. $23.000 pagaron el pedido #1832 (3 dic). Este pedido queda por cobrar $23.000.'))
  })

  it('varios fiados, uno con saldo, y saldo a favor', () => {
    const r = textoAvisoCobroFiados(null, { ...cobro, pagados: [
      { pedidoId: 'a', numero: 410, fecha: '2026-10-20T17:00:00.000Z', montoAplicado: 18000, saldoRestante: 0 },
      { pedidoId: 'b', numero: 438, fecha: '2026-10-23T17:00:00.000Z', montoAplicado: 2000, saldoRestante: 2000 },
    ], saldoPedidoNuevo: 0, saldoFavorAcreditado: 500 }, { esVenta: false })
    expect(r.titulo).toBe('Pedido creado')
    expect(plata(r.detalle)).toBe(plata('Se abonaron $18.000 al pedido #410 (20 oct) y $2.000 al pedido #438 (23 oct). El pedido #438 sigue debiendo $2.000. Este pedido queda pagado. Quedan $500 como saldo a favor.'))
  })

  it('fecha corta en hora de Bogotá', () => {
    expect(fechaCortaFiado('2026-12-04T03:00:00.000Z')).toBe('3 dic') // 22:00 del 3 en Bogotá
    expect(fechaCortaFiado('no-fecha')).toBe('')
  })
})
