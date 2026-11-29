import { describe, expect, it } from 'vitest'
import { bloqueadaPorEmbarque, clasificarGestionVial, esParadaGestionPendienteCercania, type PedidoParaGestionVial } from '../seleccion-recorrido-vial'

const p = (v: Partial<PedidoParaGestionVial> = {}): PedidoParaGestionVial => ({
  estadoEntrega: 'PENDIENTE',
  canal: 'DOMICILIO',
  items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 0, cantRegaloPedido: 0, cantRegaloEntrega: 0 }],
  exigible: 0,
  ...v,
})

describe('#930 elegibilidad de parada en ruta vial', () => {
  it('entrega pendiente pagada: se mantiene solo ENTREGA', () => {
    expect(clasificarGestionVial(p())).toEqual({
      tipo: 'ENTREGA', unidadesPendientes: 10, fiadoExigible: 0,
    })
  })
  it('parcial ayer y cobro exigible: una parada ENTREGA_Y_COBRO', () => {
    expect(clasificarGestionVial(p({ items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 7 }], exigible: 9000 }))).toEqual({
      tipo: 'ENTREGA_Y_COBRO', unidadesPendientes: 3, fiadoExigible: 9000,
    })
  })
  it('entrega completada con fiado: incluir únicamente COBRO', () => {
    expect(clasificarGestionVial(p({ estadoEntrega: 'ENTREGADO',
      items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 10 }], exigible: 7500 }))).toEqual({
      tipo: 'COBRO', unidadesPendientes: 0, fiadoExigible: 7500,
    })
  })
  it('entrega completamente pagada y anulados no generan visita', () => {
    expect(clasificarGestionVial(p({ estadoEntrega: 'ENTREGADO',
      items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 10 }] }))).toBeNull()
    expect(clasificarGestionVial(p({ estadoEntrega: 'ANULADO', exigible: 5000 }))).toBeNull()
  })
  it('regalo pendiente también cuenta como producto físico a entregar', () => {
    expect(clasificarGestionVial(p({ items: [{
      producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 10,
      cantRegaloPedido: 3, cantRegaloEntrega: 1,
    }] }))?.unidadesPendientes).toBe(2)
  })
  it('pedidos de punto sin entrega domiciliaria no generan reparto, salvo gestión de cobro', () => {
    expect(clasificarGestionVial(p({ canal: 'PUNTO' }))).toBeNull()
    expect(clasificarGestionVial(p({ canal: 'PUNTO', exigible: 2000 }))).toEqual({
      tipo: 'COBRO', unidadesPendientes: 0, fiadoExigible: 2000,
    })
  })
  it('el estado ENTREGADO inconsistente no reenvía productos', () => {
    expect(() => clasificarGestionVial(p({ estadoEntrega: 'ENTREGADO' }))).toThrow('ENTREGA_POR_CONCILIAR')
  })
  it('sin items modernos puede usar cantidades legacy, pero jamás perder regalos modernos', () => {
    expect(clasificarGestionVial(p({ items: [], legacyPendientes: [{ pedidas: 8, entregadas: 5 }] }))?.unidadesPendientes).toBe(3)
  })
  it('un embarque histórico no bloquea COBRO de entregado; sí una carga por entregar', () => {
    const cobrar = clasificarGestionVial(p({
      estadoEntrega: 'ENTREGADO',
      items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 10 }],
      exigible: 9000,
    }))
    const entregar = clasificarGestionVial(p())
    expect(cobrar).not.toBeNull()
    expect(entregar).not.toBeNull()
    expect(bloqueadaPorEmbarque('embarque-historico', cobrar!)).toBe(false)
    expect(bloqueadaPorEmbarque('embarque-en-ruta', entregar!)).toBe(true)
    expect(bloqueadaPorEmbarque(null, entregar!)).toBe(false)
  })
})


describe("#1052 la ruta Cercanía incluye entregas y cobros pendientes", () => {
  it("el entregado con fiado sí es parada COBRO sin reparto", () => {
    const gestion = clasificarGestionVial(p({
      estadoEntrega: "ENTREGADO", exigible: 7500,
      items: [{ producto: "PACA_AGUA", cantPedido: 10, cantEntrega: 10 }],
    }));
    expect(gestion?.tipo).toBe("COBRO"); // conservar el clasificador genérico de #930
    expect(esParadaGestionPendienteCercania(gestion)).toBe(true);
  });

  it("incluye parciales con deuda o pagados cuando todavía falta producto", () => {
    expect(esParadaGestionPendienteCercania(clasificarGestionVial(p({
      items: [{ producto: "PACA_AGUA", cantPedido: 10, cantEntrega: 5 }],
      exigible: 10000,
    })))).toBe(true);
    expect(esParadaGestionPendienteCercania(clasificarGestionVial(p()))).toBe(true);
  });

  it("cobro de cliente registrado en punto sí es parada; pagado no", () => {
    expect(esParadaGestionPendienteCercania(clasificarGestionVial(p({
      canal: "PUNTO", exigible: 2000,
    })))).toBe(true);
    expect(esParadaGestionPendienteCercania(clasificarGestionVial(p({
      canal: "PUNTO", exigible: 0,
    })))).toBe(false);
    expect(esParadaGestionPendienteCercania(null)).toBe(false);
  });
});
