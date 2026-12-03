// #1147 — La lista de pedidos mostraba solo la cantidad PEDIDA. Un pedido de 30
// pacas con 20 entregadas se veía idéntico a uno completo, y su estado decía
// «Pendiente» como si no hubiera salido nada. Dos afirmaciones falsas en la misma fila.
//
// El cálculo de `valorEntregadoPedidoCentavos` ya era correcto (verificado en el issue
// con 6 tests, correcto desde #630/#959). El defecto era de presentación: qué cantidad
// y qué estado se enseñan en la lista.
import { describe, expect, it } from 'vitest'
import { estadoEntregaItems, cantidadesItem, getItemsFromPedido } from '../../pedido-items'

describe('#1147 · la lista distingue entregado de pedido', () => {
  it('un pedido completo es «completo», no «parcial»', () => {
    expect(estadoEntregaItems([{ cantPedido: 30, cantEntrega: 30 }])).toBe('completo')
  })

  it('20 entregadas de 30 es «parcial»: el caso del issue', () => {
    expect(estadoEntregaItems([{ cantPedido: 30, cantEntrega: 20 }])).toBe('parcial')
  })

  it('entregar CERO no es parcial, es pendiente', () => {
    // Un pedido sin nada entregado no puede rotularse «Parcial»: sugiere que salió algo.
    expect(estadoEntregaItems([{ cantPedido: 20, cantEntrega: 0 }])).toBe('pendiente')
  })

  it('los regalos cuentan como pedido y como entrega', () => {
    // 20 con precio + 5 de regalo = 25 pedidas; 25 entregadas → completo.
    expect(estadoEntregaItems([{ cantPedido: 20, cantRegaloPedido: 5, cantEntrega: 25 }])).toBe('completo')
    expect(cantidadesItem({ cantPedido: 20, cantRegaloPedido: 5, cantEntrega: 25 })).toEqual({ pedido: 25, entregado: 25 })
  })

  it('varias líneas: suma antes de decidir', () => {
    // 10/10 de una línea y 5/20 de otra → global 15/30 = parcial.
    expect(estadoEntregaItems([
      { cantPedido: 10, cantEntrega: 10 },
      { cantPedido: 20, cantEntrega: 5 },
    ])).toBe('parcial')
  })

  it('sin cantEntrega no se inventa estado: devuelve «desconocido»', () => {
    // Pedidos legacy o consumidores que no piden la columna. Antes de #472 el dato
    // no existía; asumir 0 marcaría «pendiente» un pedido que quizá se entregó.
    expect(estadoEntregaItems([{ cantPedido: 30 }])).toBe('desconocido')
  })

  it('sin items tampoco se inventa', () => {
    expect(estadoEntregaItems([])).toBe('desconocido')
  })

  it('getItemsFromPedido propaga cantEntrega a la lista', () => {
    // Sin esto el chip no tiene de dónde leer y todo saldría «desconocido».
    const pedido = {
      items: [
        { producto: 'PACA_AGUA', cantPedido: 30, cantEntrega: 20, cantRegaloPedido: 0, cantRegaloEntrega: 0 },
      ],
    } as never
    const items = getItemsFromPedido(pedido)
    expect(items).toHaveLength(1)
    expect(items[0].cantEntrega).toBe(20)
    expect(estadoEntregaItems(items)).toBe('parcial')
  })

  it('un pedido de precio completo no cambia el total: solo se lee distinto', () => {
    // El importe no lo calcula esta capa; se deja constancia del criterio del issue:
    // 30 pacas a $69.000 con 20 entregadas → lo entregado vale $46.000.
    const precioCentavos = 230000 // $2.300 por paca
    const { pedido, entregado } = cantidadesItem({ cantPedido: 30, cantEntrega: 20 })
    expect(pedido * precioCentavos).toBe(6900000)
    expect(entregado * precioCentavos).toBe(4600000)
  })
})
