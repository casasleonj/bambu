import { describe, it, expect } from 'vitest'
import { esPedidoTrasladado, MENSAJE_PEDIDO_TRASLADADO } from '../pedido-trasladado'

describe('#865 F2d · esPedidoTrasladado', () => {
  it('reconoce el error de la guarda por ORM y por SQL crudo', () => {
    expect(esPedidoTrasladado(new Error('Invalid `prisma.pedido.update()`: ERROR: PEDIDO_TRASLADADO: el pedido x ya fue trasladado'))).toBe(true)
    expect(esPedidoTrasladado({ code: 'P2010', message: 'Raw query failed. Code: P0001. Message: ERROR: PEDIDO_TRASLADADO: ...' })).toBe(true)
  })
  it.each([null, undefined, 'PEDIDO_TRASLADADO', 42, {}, new Error('otro fallo'), { message: 12 }])('no confunde %s', valor => {
    expect(esPedidoTrasladado(valor)).toBe(false)
  })
  it('el mensaje al usuario no expone ids ni SQL', () => {
    expect(MENSAJE_PEDIDO_TRASLADADO).not.toMatch(/SQL|UPDATE|cmx|trigger/i)
  })
})
