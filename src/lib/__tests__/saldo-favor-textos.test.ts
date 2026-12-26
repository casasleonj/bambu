// @tests #696 — textos y lectura del saldo a favor de una fila de cliente.
import { describe, it, expect } from 'vitest'
import { saldoFavorDeFila, tituloMovimientoSaldoFavor } from '../saldo-favor-textos'

describe('saldoFavorDeFila', () => {
  it('lee números y textos decimales', () => {
    expect(saldoFavorDeFila({ saldoFavor: 4000 })).toBe(4000)
    expect(saldoFavorDeFila({ saldoFavor: '1500.50' })).toBe(1500.5)
  })
  it('sin dato, cero, negativo o ilegible es 0', () => {
    expect(saldoFavorDeFila({})).toBe(0)
    expect(saldoFavorDeFila({ saldoFavor: null })).toBe(0)
    expect(saldoFavorDeFila({ saldoFavor: -5 })).toBe(0)
    expect(saldoFavorDeFila({ saldoFavor: 'abc' })).toBe(0)
  })
})

describe('tituloMovimientoSaldoFavor', () => {
  it('#561: un ingreso con origen de excedente de creación dice el origen propio', () => {
    expect(tituloMovimientoSaldoFavor({ tipo: 'ENTRADA_COBRO', origenTipo: 'Excedente de pago de pedido' }))
      .toBe('Excedente de pago de pedido')
  })
  it('un ingreso de cobro de fiado conserva su texto de siempre', () => {
    expect(tituloMovimientoSaldoFavor({ tipo: 'ENTRADA_COBRO', origenTipo: 'PAGAR_FIADO' }))
      .toBe('Entregó de más al pagar fiados')
  })
})
