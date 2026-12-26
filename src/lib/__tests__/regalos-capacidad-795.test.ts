import { describe, expect, it } from 'vitest'
import { unidadesPedido, pesoPedido, splitPedidosByCapacity } from '@/lib/embarque-auto'
import { PESOS_KG, pedidoParaCargaPendiente, pedidosParaCompromisoPendiente, calcularPacasEmbarque, proyectarCompromisosAsignacion, esEstadoAsignableEmbarque } from '@/lib/embarque-capacidad'
import { derivarCarga, resumenSeleccion } from '@/app/(app)/embarques/embarques-client/nuevo-embarque/derivar-carga'
import { cargaAgregada, unidadesTotales, pesoTotalKg } from '@/modules/planificador/domain/services/capacidad.service'
import { getPedidoClienteDisplay } from '@/lib/pedido-display'
import { unidadesFisicasEntregadas } from '@/lib/unidades-entregadas-dia'

describe('#795 · logística física, sin multiplicar dinero por regalos', () => {
  const p = { cPacaAguaPed: 60, items: [{ producto: 'PACA_AGUA', cantPedido: 60, cantRegaloPedido: 3 }] }
  it('planificador, autoembarque y carga agregada usan la misma cantidad física', () => {
    expect(unidadesPedido(p)).toBe(63)
    expect(pesoPedido(p)).toBe(63 * PESOS_KG.PACA_AGUA)
    expect(cargaAgregada([p]).PACA_AGUA).toBe(63)
    expect(unidadesTotales([p])).toBe(63)
    expect(pesoTotalKg([p])).toBe(63 * PESOS_KG.PACA_AGUA)
  })
  it('el regalo puede hacer necesario otro viaje, no queda fuera de la capacidad', () => {
    const segundo = { cPacaAguaPed: 2 }
    expect(splitPedidosByCapacity([p, segundo], 64)).toEqual([[p], [segundo]])
  })
  it('el viaje siguiente carga 50+2 pendientes; no vuelve a cargar las 11 ya entregadas', () => {
    const parcial = { ...p, items: [{ ...p.items[0], cantEntrega: 10, cantRegaloEntrega: 1 }] }
    expect(derivarCarga([parcial]).PACA_AGUA).toBe(52)
    expect(resumenSeleccion([parcial]).unidades).toBe(52)
    const pendiente = pedidoParaCargaPendiente(parcial)
    expect(cargaAgregada([pendiente]).PACA_AGUA).toBe(52)
    expect(pedidoParaCargaPendiente(pendiente)).toEqual(pendiente)
    expect(parcial.items[0].cantPedido).toBe(60)
  })
  it('fallback físico del cierre conserva el regalo entregado y nunca suma otra vez el legacy', () => {
    expect(unidadesFisicasEntregadas({ cPacaAguaEnt: 10, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0,
      items: [{ producto: 'PACA_AGUA', cantEntrega: 10, cantRegaloEntrega: 1 }] }).agua).toBe(11)
  })
})

describe('#429/#452 asignación y recuperación', () => {
  it('5 ya cargadas no son otros 5 compromisos: recuperación 3 + parcial 7–5 = 5', () => {
    const recuperacion = { estadoEntrega: 'NO_ENTREGADO', items: [{ producto: 'PACA_AGUA', cantPedido: 3, cantEntrega: 0 }] }
    const parcial = { estadoEntrega: 'PENDIENTE', cPacaAguaPed: 99, items: [{ producto: 'PACA_AGUA', cantPedido: 7, cantEntrega: 5 }] }
    const cerrados = ['CANCELADO', 'ANULADO', 'ENTREGADO', 'NO_ENTREGADO'].map(estadoEntrega => ({ estadoEntrega, cPacaAguaPed: 20 }))
    expect(proyectarCompromisosAsignacion(cerrados, [recuperacion, parcial])).toEqual({ unidades: 5, pesoKg: 5 * PESOS_KG.PACA_AGUA })
    expect(parcial.cPacaAguaPed).toBe(99)
  })
  it('pedido activo y regalo pendiente se suman por separado; un cancelado no aporta', () => {
    const compromisos = pedidosParaCompromisoPendiente([
      { estadoEntrega: 'EN_RUTA', items: [{ producto: 'PACA_AGUA', cantPedido: 6, cantEntrega: 2, cantRegaloPedido: 2, cantRegaloEntrega: 1 }] },
      { estadoEntrega: 'CANCELADO', cPacaAguaPed: 88 },
    ])
    expect(calcularPacasEmbarque(compromisos)).toBe(5)
    expect(esEstadoAsignableEmbarque('NO_ENTREGADO')).toBe(true)
    expect(esEstadoAsignableEmbarque('PENDIENTE')).toBe(true)
    for (const estado of ['ANULADO','CANCELADO','ENTREGADO','EN_RUTA']) expect(esEstadoAsignableEmbarque(estado)).toBe(false)
  })
  it('dos negocios homónimos muestran titular distinto y un pedido personal conserva su nombre', () => {
    const a = getPedidoClienteDisplay({ clienteId: 'a', nombreCli: 'Ana', negocioId: 'na', nombreNegocioCli: 'Tienda Norte' })
    const b = getPedidoClienteDisplay({ clienteId: 'b', nombreCli: 'Beatriz', negocioId: 'nb', nombreNegocioCli: 'Tienda Norte' })
    const personal = getPedidoClienteDisplay({ clienteId: 'a', nombreCli: 'Ana' })
    expect(a).toMatchObject({ nombrePrincipal: 'Tienda Norte', subtextoPersona: 'de Ana' })
    expect(b).toMatchObject({ nombrePrincipal: 'Tienda Norte', subtextoPersona: 'de Beatriz' })
    expect(personal.nombrePrincipal).toBe('Ana')
  })
})
