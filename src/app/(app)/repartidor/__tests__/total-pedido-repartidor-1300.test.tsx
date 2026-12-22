// @tests #1300 — «Pedidos asignados» del repartidor: un monto que el servidor oculta (llega en 0) nunca se dibuja
// como «$ 0», que se lee como «no se cobra». Se ve igual que cualquier otro monto oculto: «$**».
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TotalPedidoRepartidor } from '../total-pedido-repartidor'

describe('#1300 · total del pedido en la lista del repartidor', () => {
  it('con los precios ocultos, el total que llega en 0 se muestra enmascarado, no «$ 0»', () => {
    render(<TotalPedidoRepartidor total={0} saldo={0} userRole="REPARTIDOR" preciosOcultos />)
    const total = screen.getByTestId('repartidor-total-pedido')
    expect(total.textContent).toBe('$**')
    expect(total.textContent).not.toMatch(/\$\s*0/)
    expect(screen.queryByTestId('repartidor-debe-pedido')).toBeNull()
  })

  it('con los precios ocultos tampoco se muestra lo que debe, aunque llegue un saldo', () => {
    render(<TotalPedidoRepartidor total={0} saldo={5000} userRole="REPARTIDOR" preciosOcultos />)
    expect(screen.queryByTestId('repartidor-debe-pedido')).toBeNull()
  })

  it('sin ocultar, quien puede ver montos ve el total y lo que debe', () => {
    render(<TotalPedidoRepartidor total={5600} saldo={2000} userRole="ADMIN" preciosOcultos={false} />)
    expect(screen.getByTestId('repartidor-total-pedido').textContent).toMatch(/5\.600/)
    expect(screen.getByTestId('repartidor-debe-pedido').textContent).toMatch(/2\.000/)
  })

  it('sin ocultar, un pedido que de verdad vale $0 se sigue viendo en $0', () => {
    render(<TotalPedidoRepartidor total={0} saldo={0} userRole="ADMIN" preciosOcultos={false} />)
    expect(screen.getByTestId('repartidor-total-pedido').textContent).toMatch(/\$\s*0/)
  })
})
