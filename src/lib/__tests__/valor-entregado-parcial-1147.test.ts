// #1147 — Pedido parcial: la venta del día debe contar lo ENTREGADO, no el total del pedido.
//
// Caso del issue: 30 pacas / $69.000, se entregan 20 / $46.000. La venta del día
// debe incluir $46.000, nunca $69.000; las 10 restantes ($23.000) quedan
// «por entregar», no como deuda del cliente por lo que ya recibió.
import { describe, expect, it } from 'vitest'
import { valorEntregadoPedidoCentavos, importesEntregaPedido } from '@/lib/valor-entregado-pedido'

const pedidoParcial = {
  total: 69000,
  estadoEntrega: 'PARCIAL',
  saldo: 23000,
  totalPagado: 46000,
  items: [{ cantEntrega: 20, precio: 2300 }], // 20 pacas × $2.300 = $46.000
}

describe('#1147 · parciales: se cuenta lo entregado, no el total', () => {
  it('el valor entregado son $46.000, no los $69.000 del pedido', () => {
    expect(valorEntregadoPedidoCentavos(pedidoParcial)).toBe(4600000)
    expect(valorEntregadoPedidoCentavos(pedidoParcial) / 100).not.toBe(69000)
  })

  it('las 10 pacas restantes quedan como «por entregar» ($23.000), no como deuda del cliente', () => {
    const r = importesEntregaPedido(pedidoParcial)
    expect(r.entregado).toBe(46000)
    expect(r.pendienteEntrega).toBe(23000)
    expect(r.parcial).toBe(true)
  })

  it('un pedido ENTREGADO sí vale su total', () => {
    expect(valorEntregadoPedidoCentavos({
      total: 69000, estadoEntrega: 'ENTREGADO', items: [{ cantEntrega: 30, precio: 2300 }],
    })).toBe(6900000)
  })

  it('un anulado vale cero aunque tenga líneas con cantidad entregada', () => {
    expect(valorEntregadoPedidoCentavos({
      total: 69000, estadoEntrega: 'ANULADO', items: [{ cantEntrega: 20, precio: 2300 }],
    })).toBe(0)
  })

  it('varias entregas parciales suman su cantidad, sin duplicar el pedido', () => {
    // 12 + 8 = 20 pacas entregadas de las 30.
    expect(valorEntregadoPedidoCentavos({
      total: 69000, estadoEntrega: 'PARCIAL',
      items: [{ cantEntrega: 12, precio: 2300 }, { cantEntrega: 8, precio: 2300 }],
    })).toBe(4600000)
  })

  it('sin items ni entrega completa, no inventa importe', () => {
    expect(valorEntregadoPedidoCentavos({ total: 69000, estadoEntrega: 'PENDIENTE', items: [] })).toBe(0)
  })
})
