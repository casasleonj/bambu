import { describe, expect, it } from 'vitest'
import { entregadoPorOrigen, cuadrePorOrigen } from '../cierre-totales'

// #1029 HU-04 (maquetas aprobadas 15-dic, «Aprobar todo»): «Entregado hoy por tipo de venta»
// se cuenta con lo que SALIÓ ese día (misma base que «Entregado hoy»), no con los pedidos creados.
describe('entregadoPorOrigen', () => {
  it('agrupa lo entregado hoy por el tipo de venta del pedido, incluidos pedidos creados otros días', () => {
    const porPedido = new Map([['a', 1_000_000], ['b', 500_000], ['c', 250_000]])
    const origen = new Map([['a', 'PEDIDO'], ['b', 'VENTA_RAPIDA'], ['c', 'PEDIDO']])
    expect(entregadoPorOrigen(porPedido, origen)).toEqual([
      { origen: 'PEDIDO', total: 12_500, count: 2 },
      { origen: 'VENTA_RAPIDA', total: 5_000, count: 1 },
    ])
  })

  it('no inventa un tipo: un pedido sin origen conocido queda como SIN_ORIGEN y sigue sumando', () => {
    const r = entregadoPorOrigen(new Map([['x', 300_000]]), new Map())
    expect(r).toEqual([{ origen: 'SIN_ORIGEN', total: 3_000, count: 1 }])
  })

  it('ignora pedidos con valor 0 entregado hoy', () => {
    expect(entregadoPorOrigen(new Map([['a', 0]]), new Map([['a', 'PEDIDO']]))).toEqual([])
  })
})

describe('cuadrePorOrigen', () => {
  it('cuadra cuando la suma menos las correcciones de entregas anteriores da «Entregado hoy»', () => {
    const filas = [{ origen: 'PEDIDO', total: 318_000, count: 21 }, { origen: 'VENTA_RAPIDA', total: 86_000, count: 9 }, { origen: 'VENTA_LIBRE', total: 14_000, count: 2 }]
    expect(cuadrePorOrigen(filas, 6_000, 412_000)).toEqual({ suma: 412_000, diferencia: 0 })
  })

  it('informa la diferencia exacta en pesos cuando no cuadra (sin errores de decimales)', () => {
    const filas = [{ origen: 'PEDIDO', total: 0.1, count: 1 }, { origen: 'VENTA_RAPIDA', total: 0.2, count: 1 }]
    expect(cuadrePorOrigen(filas, 0, 0.3)).toEqual({ suma: 0.3, diferencia: 0 })
    expect(cuadrePorOrigen(filas, 0, 1.3)).toEqual({ suma: 0.3, diferencia: -1 })
  })
})
