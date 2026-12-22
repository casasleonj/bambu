import { describe, expect, it } from 'vitest'
import { pedidosEnAuditorias865, reconstruirEvidenciaFifo865, type PedidoFifo865 } from '../fiado-conciliacion-historica'

const ids: PedidoFifo865[] = [{ id: 'antiguo', numero: 10, negocioId: null }, { id: 'nuevo', numero: 15, negocioId: null }]
const registros = (cambios: Record<string, unknown> = {}, aplicaciones = [
  { pedidoId: 'antiguo', numero: 10, montoAplicado: 18.23 },
  { pedidoId: 'nuevo', numero: 15, montoAplicado: 5 },
]) => [{
  id: 'audit', fecha: new Date('2026-12-14T14:00:00Z'),
  datos: JSON.stringify({
    operacion: 'COBRO_FIADO_V2', huella: 'huella', origen: 'ENTREGA_RUTA', pedidoEntregadoId: 'nuevo', recibidoPorId: 'repartidor-b',
    resultado: { clienteId: 'cliente', montoRecibido: 25, montoAplicado: 23.23, montoSobrante: 1.77, pagosAplicados: aplicaciones }, ...cambios,
  }),
}]

describe('conciliación histórica #865 (solo lectura)', () => {
  it('distingue pedido donde se originó el cobro, pedidos aplicados y quien recibió', () => {
    const filas = registros()
    expect(pedidosEnAuditorias865(filas, 'cliente')).toEqual(['nuevo', 'antiguo'])
    expect(reconstruirEvidenciaFifo865(filas, 'cliente', ids)).toEqual([expect.objectContaining({
      estado: 'TRAZA_REGISTRADA', pedidoOrigen: ids[1], recibidoPorId: 'repartidor-b', montoRecibidoCentavos: 2500,
      aplicaciones: [{ pedido: ids[0], montoCentavos: 1823, esOtroPedido: true }, { pedido: ids[1], montoCentavos: 500, esOtroPedido: false }],
    })])
  })
  it('no infiere el pedido origen a partir de un cobro aislado', () => {
    expect(reconstruirEvidenciaFifo865(registros({ pedidoEntregadoId: undefined }), 'cliente', ids)[0])
      .toMatchObject({ estado: 'POR_CONCILIAR', motivo: 'SIN_PEDIDO_ORIGEN' })
  })
  it('no muestra ni cruza referencias de otro titular', () => {
    expect(pedidosEnAuditorias865(registros(), 'otro')).toEqual([])
    expect(reconstruirEvidenciaFifo865(registros(), 'otro', ids)[0]).toMatchObject({ motivo: 'REGISTRO_INCONSISTENTE' })
    expect(reconstruirEvidenciaFifo865(registros(), 'cliente', [ids[1]])[0]).toMatchObject({ motivo: 'PEDIDO_NO_VERIFICABLE' })
  })
  it('señala un cruce histórico entre negocio y persona sin adjudicar importes', () => {
    const [caso] = reconstruirEvidenciaFifo865(registros(), 'cliente', [ids[0], { ...ids[1], negocioId: 'tienda' }])
    expect(caso).toMatchObject({ estado: 'POR_CONCILIAR', motivo: 'ENTRE_GRUPOS' })
    expect(caso).not.toHaveProperty('aplicaciones')
  })
  it('rechaza aplicaciones duplicadas, cifras inconsistentes y fracciones subcentavo', () => {
    for (const aplicaciones of [
      [{ pedidoId: 'antiguo', numero: 10, montoAplicado: 10 }, { pedidoId: 'antiguo', numero: 10, montoAplicado: 13.23 }],
      [{ pedidoId: 'antiguo', numero: 10, montoAplicado: 23.22 }],
      [{ pedidoId: 'antiguo', numero: 10, montoAplicado: 23.2301 }],
    ]) expect(reconstruirEvidenciaFifo865(registros({}, aplicaciones), 'cliente', ids)[0]).toMatchObject({ motivo: 'REGISTRO_INCONSISTENTE' })
  })
  it('rechaza un JSON ilegible o número de pedido inconsistente', () => {
    const fila = { ...registros()[0], datos: 'ilegible COBRO_FIADO_V2' }
    expect(reconstruirEvidenciaFifo865([fila], 'cliente', ids)[0]).toMatchObject({ motivo: 'REGISTRO_INCONSISTENTE' })
    expect(reconstruirEvidenciaFifo865(registros(), 'cliente', [{ ...ids[0], numero: 55 }, ids[1]])[0]).toMatchObject({ motivo: 'PEDIDO_NO_VERIFICABLE' })
  })
})
