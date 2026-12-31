import { describe, expect, it } from 'vitest'
import { repartirPagosComerciales, valorarPorcionesComerciales, resumirPorcionesMision, type PedidoComercialMision, type HechoComercialMision, type PagoComercialMision } from '../resumen-comercial-mision.service'

const fecha=(dia:number)=>new Date(`2026-12-${dia}T15:00Z`)
const pedido=(cambios:Partial<PedidoComercialMision>={}):PedidoComercialMision=>({
  id:'P',embarqueId:'B',estadoEntrega:'PENDIENTE',total:100000,totalPagado:30000,saldo:70000,totalTrasladado:0,
  items:[{producto:'PACA_AGUA',precio:10000,cantPedido:10,cantEntrega:0,cantRegaloEntrega:0}],...cambios,
})
const pago=(cambios:Partial<PagoComercialMision>={}):PagoComercialMision=>({
  id:'x',fecha:fecha(26),metodo:'EFECTIVO',monto:30000,embarqueId:null,correcciones:[],...cambios,
})
const hecho=(id:string,misionId:string,cantidad:number,dia:number,cantidadRegalo=0):HechoComercialMision=>({
  id,pedidoId:'P',fecha:fecha(dia),repartidorId:'R',fuente:'AUDITORIA',cantidades:[{producto:'PACA_AGUA',cantidad,cantidadRegalo}],misionId,
})
describe('#1347 lectura comercial de porciones',()=>{
  it('100.000 pendientes, 30.000 anticipados, 70.000 restantes; no inventa entrega',()=>{
    const p=pedido(), ps=valorarPorcionesComerciales(p,[])!
    expect(ps.map(e=>[e.misionId,e.valorCentavos,e.pendiente])).toEqual([['B',10000000,true]])
    const a=repartirPagosComerciales(p,ps,[pago()])!
    expect(a.map(x=>x.centavos)).toEqual([3000000])
    expect(ps[0].valorCentavos-a[0].centavos).toBe(7000000)
  })
  it('dos viajes, entrega y crédito no duplicados: A4, B2, B pendiente4',()=>{
    const p=pedido({estadoEntrega:'EN_RUTA',items:[{producto:'PACA_AGUA',precio:10000,cantPedido:10,cantEntrega:6,cantRegaloEntrega:0}],totalPagado:50000,saldo:50000})
    const ps=valorarPorcionesComerciales(p,[hecho('h1','A',4,25),hecho('h2','B',2,26)])!
    expect(ps.map(e=>[e.misionId,e.valorCentavos,e.pendiente])).toEqual([['A',4000000,false],['B',2000000,false],['B',4000000,true]])
    const a=repartirPagosComerciales(p,ps,[pago({monto:30000,fecha:fecha(24)}),pago({id:'y',monto:20000,embarqueId:'B',metodo:'BONO'})])!
    expect(a.map(x=>[x.porcion.misionId,x.pago.metodo,x.centavos])).toEqual([['A','EFECTIVO',3000000],['A','BONO',1000000],['B','BONO',1000000]])
  })
  it('regalos no valen dinero y parcial conserva redondeo de su propia línea',()=>{
    const p=pedido({total:1,totalPagado:0,saldo:1,estadoEntrega:'ENTREGADO',items:[{producto:'PACA_AGUA',precio:0.333333,cantPedido:3,cantEntrega:3,cantRegaloEntrega:1}]})
    const ps=valorarPorcionesComerciales(p,[hecho('h1','A',1,25),hecho('h2','B',3,26,1)])!
    expect(ps.map(e=>e.valorCentavos)).toEqual([33,67])
  })
  it('no presume atribución incompleta, ajustes ambiguos, ni cuotas sin evidencia',()=>{
    const p=pedido({estadoEntrega:'EN_RUTA',items:[{producto:'PACA_AGUA',precio:10000,cantPedido:10,cantEntrega:4,cantRegaloEntrega:0}]})
    expect(valorarPorcionesComerciales(p,[])).toBeNull()
    expect(valorarPorcionesComerciales(p,[{...hecho('h','A',4,25),misionId:undefined}])).toBeNull()
    expect(valorarPorcionesComerciales(p,[hecho('h','A',3,25)])).toBeNull()
    const pendiente=pedido(), ps=valorarPorcionesComerciales(pendiente,[])!
    expect(repartirPagosComerciales(pendiente,ps,[pago({monto:29999})])).toBeNull()
    expect(repartirPagosComerciales({...pendiente,totalTrasladado:1000,saldo:69000},ps,[pago()])).toBeNull()
  })
  it('corrección neta no es dinero nuevo y pedido anulado no genera venta',()=>{
    const p=pedido(), ps=valorarPorcionesComerciales(p,[])!
    expect(repartirPagosComerciales(p,ps,[pago({monto:50000,correcciones:[{montoRevertido:20000}]})])?.map(x=>x.centavos)).toEqual([3000000])
    expect(valorarPorcionesComerciales({...p,estadoEntrega:'ANULADO'},[])).toEqual([])
  })
  it('NO_ENTREGADO libera el valor pendiente, no atribuye a la ruta anterior',()=>{
    expect(valorarPorcionesComerciales(pedido({estadoEntrega:'NO_ENTREGADO'}),[])?.map(e=>e.misionId)).toEqual([null])
  })
  it('separa el cobro de una entrega previa de los cobros de esta venta y anticipos',()=>{
    const p=pedido({estadoEntrega:'EN_RUTA',items:[{producto:'PACA_AGUA',precio:10000,cantPedido:10,cantEntrega:6,cantRegaloEntrega:0}],totalPagado:50000,saldo:50000})
    const ps=valorarPorcionesComerciales(p,[hecho('h1','A',4,25),hecho('h2','B',2,27)])!
    const aplicaciones=repartirPagosComerciales(p,ps,[pago({monto:30000,fecha:fecha(24)}),pago({id:'y',fecha:fecha(27),monto:20000,embarqueId:'B'})])!
    const r=resumirPorcionesMision({embarqueId:'B',estado:'EN_RUTA',despachadoAt:fecha(26),actuales:new Set(['P']),candidatos:new Set(['P']),entregaVerificada:true,pedidos:[{pedido:p,porciones:ps,aplicaciones}],idsPagosRuta:new Set(['y'])})
    expect(r.pendientes).toMatchObject({valor:40000,porCobrar:40000,pagadoFueraRuta:0})
    expect(r.ventas).toMatchObject({valor:20000,cobroRutaEfectivo:10000,porCobrar:10000})
    expect(r.cobroOtrasEntregas).toEqual({efectivo:10000,digital:0})
  })
  it('saldo a favor no verificado se distingue de efectivo y no declara saldo cero',()=>{
    const p=pedido({totalPagado:100000,saldo:0}), ps=valorarPorcionesComerciales(p,[])!
    const v=pago({monto:100000,metodo:'BONO'})
    const base={embarqueId:'B',estado:'ABIERTO',despachadoAt:null,actuales:new Set(['P']),candidatos:new Set<string>(),entregaVerificada:true,idsPagosRuta:new Set<string>()}
    const r=resumirPorcionesMision({...base,pedidos:[{pedido:p,porciones:ps,aplicaciones:repartirPagosComerciales(p,ps,[v])}]})
    expect(r.pendientes).toMatchObject({valor:100000,saldoFavorRegistrado:100000,saldoFavorSinVerificar:100000,porCobrar:null,cobroRutaEfectivo:0})
    const verificado=resumirPorcionesMision({...base,pedidos:[{pedido:p,porciones:ps,aplicaciones:repartirPagosComerciales(p,ps,[{...v,bonoVerificado:true}])}]})
    expect(verificado.pendientes).toMatchObject({saldoFavorRegistrado:100000,saldoFavorSinVerificar:0,porCobrar:0})
  })
  it('incertidumbre comercial no se enmascara por el cero físico ni se presume deuda previa',()=>{
    const p=pedido()
    const r=resumirPorcionesMision({embarqueId:'B',estado:'ABIERTO',despachadoAt:null,actuales:new Set(['P']),candidatos:new Set(['P']),entregaVerificada:false,pedidos:[{pedido:p,porciones:null,aplicaciones:null}],idsPagosRuta:new Set(['y'])})
    expect(r.pendientes?.valor).toBeNull()
    expect(r.ventas?.valor).toBeNull()
    expect(r.cobroOtrasEntregas).toBeNull()
  })

})

it('#1392: anticipos no se duplican al separar porciones asignadas y no asignadas',()=>{
  const p=pedido({estadoEntrega:'EN_RUTA',total:48000,totalPagado:25000,saldo:23000,
    items:[{id:'agua',producto:'PACA_AGUA',precio:2300,cantPedido:18,cantEntrega:0,cantRegaloPedido:0,cantRegaloEntrega:0},
      {id:'hielo',producto:'PACA_HIELO',precio:3300,cantPedido:2,cantEntrega:0,cantRegaloPedido:0,cantRegaloEntrega:0}],
    reservaParcialEmbarque:{version:1,embarqueId:'B',lineas:[
      {itemId:'agua',producto:'PACA_AGUA',limiteEntrega:10,limiteRegaloEntrega:0},
      {itemId:'hielo',producto:'PACA_HIELO',limiteEntrega:0,limiteRegaloEntrega:0},
    ]}})
  const ps=valorarPorcionesComerciales(p,[])!
  expect(ps.map(e=>[e.misionId,e.valorCentavos])).toEqual([['B',2300000],[null,2500000]])
  const a=repartirPagosComerciales(p,ps,[pago({monto:25000})])!
  expect(a.map(x=>[x.porcion.misionId,x.centavos])).toEqual([['B',2300000],[null,200000]])
  expect(p.totalPagado).toBe(25000)
})
