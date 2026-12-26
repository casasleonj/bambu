// @tests FASE 8 — botellones (movimientos físicos separados)
// ADR-BOTELLONES-001, contrato §16: recogido ≠ entregado. #353: la recogida va sobre el pedido del cliente.

import { describe, it, expect } from 'vitest'
import { botellonesDelPedido, construirMovimientoRecogidaBotellon } from '../botellones.service'
import { validarMovimientoFisico } from '../ledger-fisico.service'

describe('botellones — contrato §16 y #353', () => {
  it('recogida es un RETORNO (repartidor→almacén), no una entrega', () => {
    const m = construirMovimientoRecogidaBotellon({ cantidad: 3, pedidoId: 'p1', clienteId: 'c1' })
    expect(m.tipo).toBe('RETORNO')
    expect(m.producto).toBe('BOTELLON')
    expect(m.origen).toBe('VEHICULO')
    expect(m.destino).toBe('ALMACEN')
    expect(validarMovimientoFisico(m)).toEqual([])
  })

  it('#353: la recogida queda atribuida al pedido y a su cliente', () => {
    const m = construirMovimientoRecogidaBotellon({ cantidad: 1, pedidoId: 'p1', clienteId: 'c1' })
    expect(m.metadata).toEqual({ tipoEnvase: 'RECOGIDO', pedidoId: 'p1', clienteId: 'c1' })
  })

  it('#353: botellones del pedido por líneas (con regalo) o, en pedidos antiguos, por los campos legacy', () => {
    expect(botellonesDelPedido({ items: [{ producto: 'BOTELLON', cantPedido: 2, cantRegaloPedido: 1 }, { producto: 'PACA_AGUA', cantPedido: 5 }] })).toBe(3)
    expect(botellonesDelPedido({ items: [], cBotellonDomPed: 2, cBotellonFabPed: 0 })).toBe(2)
    expect(botellonesDelPedido({ items: [{ producto: 'PACA_AGUA', cantPedido: 5 }] })).toBe(0)
  })
})
