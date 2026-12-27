import { describe, expect, it } from 'vitest'
import type { EntregaConsulta } from '@/lib/entregas-consulta'
import { proyectarEntregasAtribuidas, type MovimientoParaEntrega, type PedidoConOrigenEntrega } from '../resumen-entregas-mision.service'

const p = (over:Partial<PedidoConOrigenEntrega>={}):PedidoConOrigenEntrega=>({ id:'p',embarqueId:'b',embarqueOrigenId:null,origen:'PEDIDO',estadoEntrega:'EN_RUTA',items:[{cantEntrega:8,cantRegaloEntrega:0}],...over })
const h = (id:string, mision:string|null|undefined, cantidad:number, over:Partial<EntregaConsulta>={}):EntregaConsulta=>({id,pedidoId:'p',fecha:new Date('2026-12-26'),repartidorId:'r',cantidades:[{producto:'PACA_AGUA',cantidad}],fuente:'AUDITORIA',...(mision!==undefined?{embarqueSalidaId:mision}:{}),...over})
const m=(embarqueId:string,cantidad:number,over:Partial<MovimientoParaEntrega>={}):MovimientoParaEntrega=>({embarqueId,producto:'PACA_AGUA',tipo:'ENTREGA',cantidad,metadata:{captura:'ENTREGA_PEDIDO',pedidoId:'p'},...over})
function calc(embarqueId:string,pedido:PedidoConOrigenEntrega,hechos:EntregaConsulta[],movimientos:MovimientoParaEntrega[]=[],explicitos=true,nacidasEntregadas=new Map<string,string>()) {
  return proyectarEntregasAtribuidas({embarqueId,candidatos:new Set([pedido.id]),explicitos:new Set(explicitos?[pedido.id]:[]),pedidos:new Map([[pedido.id,pedido]]),hechos,movimientos,nacidasEntregadas})
}

describe('#1347 entrega atribuida por misión, no acumulado',()=>{
  it('pedido parcial soltado de A y asignado B: 5 y 3, no 8 dos veces',()=>{
    const hechos=[h('a1','a',5),h('b1','b',3)]
    expect(calc('a',p(),hechos,[m('a',5)]).entregadasPedidos?.PACA_AGUA).toBe(5)
    expect(calc('b',p(),hechos,[m('b',3)]).entregadasPedidos?.PACA_AGUA).toBe(3)
  })
  it('un pedido asignado a B con toda entrega previa en A aún no ha entregado en B',()=>{
    expect(calc('b',p(),[h('a','a',8)],[],false).entregadasPedidos?.PACA_AGUA).toBe(0)
  })
  it('venta libre creada en A y entregada en B es entrega asignada en B',()=>{
    const v=p({origen:'VENTA_LIBRE',embarqueOrigenId:'a'})
    const r=calc('b',v,[h('b','b',8)],[m('b',8)])
    expect(r.entregadasPedidos?.PACA_AGUA).toBe(8)
    expect(r.entregadasVentaLibre?.PACA_AGUA).toBe(0)
  })
  it('venta libre realmente entregada en su origen se muestra en venta libre',()=>{
    const r=calc('b',p({origen:'VENTA_LIBRE',embarqueOrigenId:'b'}),[h('b','b',8)],[m('b',8)])
    expect(r.entregadasPedidos?.PACA_AGUA).toBe(0)
    expect(r.entregadasVentaLibre?.PACA_AGUA).toBe(8)
  })
  it('venta libre nacida entregada usa el fallback canónico completo; una diferida o sin origen no',()=>{
    const fact=h('historico:p',undefined,8,{fuente:'HISTORICO',precisionDia:true})
    const venta=p({origen:'VENTA_LIBRE',embarqueOrigenId:'b',estadoEntrega:'ENTREGADO'})
    expect(calc('b',venta,[fact],[],false).entregadasVentaLibre?.PACA_AGUA).toBe(8)
    expect(calc('b',p({origen:'VENTA_LIBRE',embarqueOrigenId:'a'}),[fact],[],false).entregadasVentaLibre).toBeNull()
    expect(calc('b',p({origen:'VENTA_LIBRE'}),[h('b','b',8)]).entregadasVentaLibre).toBeNull()
    expect(calc('a',p({origen:'VENTA_LIBRE',embarqueOrigenId:'a'}),[fact],[],true,new Map([['p','a']])).entregadasVentaLibre?.PACA_AGUA).toBe(8)
  })
  it('regalos en entrega actual cuentan una vez; origen físico null jamás se reasigna',()=>{
    const regalo=h('g','b',6,{regalosPedido:true,embarqueId:'b',cantidades:[{producto:'PACA_AGUA',cantidad:6,cantidadRegalo:2}]})
    expect(calc('b',p(),[regalo]).entregadasPedidos?.PACA_AGUA).toBe(6)
    const otro=h('g',null,6,{regalosPedido:true,embarqueId:'b'})
    expect(calc('b',p(),[otro],[],false).entregadasPedidos?.PACA_AGUA).toBe(0)
  })
  it('no representa evidencia ilegible, snapshot ambiguo o falta de origen como cero',()=>{
    expect(calc('b',p(),[h('incompleto','b',8,{incompleto:true})]).entregadasPedidos).toBeNull()
    expect(calc('b',p(),[h('sin-origen',undefined,8)]).entregadasPedidos).toBeNull()
    expect(calc('b',p(),[h('previa','a',8)],[],true).entregadasPedidos).toBeNull()
    expect(calc('b',p(),[]).entregadasPedidos).toBeNull()
  })
  it('sustitución y descarte no son entregas comerciales, salida anónima sin evidencia no se adivina',()=>{
    const hechos=[h('b','b',8)]
    expect(calc('b',p(),hechos,[m('b',8),m('b',2,{sustitucionEntrega:[{id:'s'}]}),m('b',1,{tipo:'DESCARTE'})]).entregadasPedidos?.PACA_AGUA).toBe(8)
    expect(calc('b',p(),hechos,[m('b',8),m('b',2,{metadata:null})]).entregadasPedidos).toBeNull()
  })
})
