import { describe, expect, it } from 'vitest'
import type { EntregaConsulta } from '@/lib/entregas-consulta'
import { entregaAnteriorAMision, acumuladoConOrigenVerificable, resolverOrigenEntrega, proyectarEntregasAtribuidas, type MovimientoParaEntrega, type PedidoConOrigenEntrega } from '../resumen-entregas-mision.service'

const p = (over:Partial<PedidoConOrigenEntrega>={}):PedidoConOrigenEntrega=>({ id:'p',embarqueId:'b',embarqueOrigenId:null,origen:'PEDIDO',estadoEntrega:'EN_RUTA',items:[{producto:'PACA_AGUA',cantEntrega:8,cantRegaloEntrega:0}],...over })
const h = (id:string, mision:string|null|undefined, cantidad:number, over:Partial<EntregaConsulta>={}):EntregaConsulta=>({id,pedidoId:'p',fecha:new Date('2026-12-26'),repartidorId:'r',cantidades:[{producto:'PACA_AGUA',cantidad}],fuente:'AUDITORIA',...(mision!==undefined?{embarqueSalidaId:mision}:{}),...over})
const m=(embarqueId:string,cantidad:number,over:Partial<MovimientoParaEntrega>={}):MovimientoParaEntrega=>({embarqueId,producto:'PACA_AGUA',tipo:'ENTREGA',cantidad,metadata:{captura:'ENTREGA_PEDIDO',pedidoId:'p'},...over})
function calc(embarqueId:string,pedido:PedidoConOrigenEntrega,hechos:EntregaConsulta[],movimientos:MovimientoParaEntrega[]=[],explicitos=true,nacidasEntregadas=new Map<string,string>(),creadaAt?:Date) {
  return proyectarEntregasAtribuidas({embarqueId,creadaAt,candidatos:new Set([pedido.id]),explicitos:new Set(explicitos?[pedido.id]:[]),pedidos:new Map([[pedido.id,pedido]]),hechos,movimientos,nacidasEntregadas})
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


describe('#1375 excluye únicamente un hecho canónico anterior a la creación',()=>{
  const creada=new Date('2026-12-28T21:56:00Z')
  const previo=h('previo',undefined,8,{fecha:new Date('2026-12-27T00:48:44Z'),registradoAt:new Date('2026-12-27T00:48:45Z'),precisionDia:false})
  it('excluye por misión, no inventa origen global ni atribuye otra venta',()=>{
    expect(entregaAnteriorAMision(previo,creada)).toBe(true)
    expect(resolverOrigenEntrega(previo,p(),new Map())).toBeUndefined()
    expect(calc('b',p(),[previo],[],false,new Map(),creada).entregadasPedidos?.PACA_AGUA).toBe(0)
    expect(calc('a',p(),[previo],[],false,new Map(),new Date('2026-12-26T00:00:00Z')).entregadasPedidos).toBeNull()
    expect(calc('b',p({origen:'VENTA_LIBRE',embarqueOrigenId:'a'}),[previo],[],false,new Map(),creada).entregadasVentaLibre?.PACA_AGUA).toBe(0)
  })
  it('no convierte acumulado de ocho con sólo cinco anteriores acreditadas en cero entregadas',()=>{
    const parcial={...previo,cantidades:[{producto:'PACA_AGUA',cantidad:5}]}
    expect(calc('b',p(),[parcial],[],false,new Map(),creada).entregadasPedidos).toBeNull()
  })
  it.each([
    {registradoAt:undefined}, {registradoAt:new Date('2026-12-28T22:00:00Z')}, {registradoAt:new Date('2026-12-26T22:00:00Z')}, {fecha:new Date('2026-12-29T00:00:00Z')},
    {precisionDia:undefined}, {precisionDia:true, fecha:new Date('2026-12-28T12:00:00-05:00')},
    {fuente:'HISTORICO' as const}, {incompleto:true}, {cantidades:null},
    {embarqueId:'b',embarqueSalidaId:'a',regalosPedido:true},
  ])('no excluye evidencia dudosa %j',cambio=>{
    const hecho={...previo,...cambio}
    expect(entregaAnteriorAMision(hecho,creada)).toBe(false)
    expect(calc('b',p(),[hecho],[],false,new Map(),creada).entregadasPedidos).toBeNull()
  })
  it('precisión día sólo cuando termina antes de crear y un origen propio explícito nunca se elimina por fecha',()=>{
    expect(entregaAnteriorAMision({...previo,precisionDia:true},creada)).toBe(true)
    const propia={...previo,embarqueSalidaId:'b'}
    expect(entregaAnteriorAMision(propia,creada)).toBe(false)
    expect(calc('b',p(),[propia],[],true,new Map(),creada).entregadasPedidos?.PACA_AGUA).toBe(8)
  })
  it('un registro DIA dentro del mismo día queda incierto aunque se registró antes de crear la misión',()=>{
    const mismoDia={...previo,precisionDia:true,fecha:new Date('2026-12-28T05:00:00Z'),registradoAt:new Date('2026-12-28T16:00:00Z')}
    expect(entregaAnteriorAMision(mismoDia,creada)).toBe(false)
    expect(entregaAnteriorAMision({...previo,registradoAt:creada},creada)).toBe(false)
    expect(entregaAnteriorAMision({...previo,fecha:creada,registradoAt:creada},creada)).toBe(false)
  })
  it('regalo legado con misión física registrada conserva ese origen frente a origen comercial ajeno',()=>{
    const regalo=h('g',undefined,8,{regalosPedido:true,embarqueId:'b'})
    const venta=p({origen:'VENTA_LIBRE',embarqueOrigenId:'a'})
    expect(resolverOrigenEntrega(regalo,venta,new Map())).toBe('b')
    expect(calc('b',venta,[regalo]).entregadasPedidos?.PACA_AGUA).toBe(8)
  })
  it('pedido soltado con evidencia explícita de pertenencia no se convierte en cero sin hecho propio',()=>{
    expect(calc('b',p({embarqueId:'c'}),[previo],[],true,new Map(),creada).entregadasPedidos).toBeNull()
    const posterior=h('posterior',undefined,1,{fecha:new Date('2026-12-28T22:10:00Z'),registradoAt:new Date('2026-12-28T22:10:01Z'),precisionDia:false})
    expect(calc('b',p(),[previo,posterior],[],false,new Map(),creada).entregadasPedidos).toBeNull()
  })
  it('acumulado de regalo exige la cobertura exacta de ambos componentes, no sólo igual total',()=>{
    const pedido={...p(),items:[{producto:'PACA_AGUA',cantEntrega:5,cantRegaloEntrega:1}]}
    const bueno={...previo,cantidades:[{producto:'PACA_AGUA',cantidad:6,cantidadRegalo:1}]}
    expect(acumuladoConOrigenVerificable(pedido,[bueno],'b',creada,new Map())).toBe(true)
    expect(acumuladoConOrigenVerificable(pedido,[{...bueno,cantidades:[{producto:'PACA_AGUA',cantidad:6,cantidadRegalo:0}]}],'b',creada,new Map())).toBe(false)
    expect(acumuladoConOrigenVerificable(pedido,[{...bueno,cantidades:[{producto:'PACA_AGUA',cantidad:6}]}],'b',creada,new Map())).toBe(false)
    expect(acumuladoConOrigenVerificable(pedido,[bueno,bueno],'b',creada,new Map())).toBe(false)
    expect(acumuladoConOrigenVerificable(pedido,[{...bueno,embarqueSalidaId:'a'}],'b',creada,new Map())).toBe(true)
    expect(acumuladoConOrigenVerificable(pedido,[{...bueno,embarqueSalidaId:'b'}],'b',creada,new Map())).toBe(false)
    const propia={...bueno,id:'propia',embarqueSalidaId:'b',cantidades:[{producto:'PACA_AGUA',cantidad:2,cantidadRegalo:1}]}
    const previa4={...previo,cantidades:[{producto:'PACA_AGUA',cantidad:4,cantidadRegalo:0}]}
    expect(acumuladoConOrigenVerificable(pedido,[propia,previa4],'b',creada,new Map(),new Set(['propia']))).toBe(true)
    const previaSinDesglose={...previa4,cantidades:[{producto:'PACA_AGUA',cantidad:4}]}
    for(const hechos of [[propia,previaSinDesglose],[previaSinDesglose,propia]]) expect(acumuladoConOrigenVerificable(pedido,hechos,'b',creada,new Map(),new Set(['propia']))).toBe(false)
    expect(acumuladoConOrigenVerificable(pedido,[propia,previa4],'b',creada,new Map())).toBe(false)
    expect(acumuladoConOrigenVerificable(pedido,[propia,{...previa4,registradoAt:new Date('2026-12-28T22:20:00Z')}],'b',creada,new Map(),new Set(['propia']))).toBe(false)
  })
})
