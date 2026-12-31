import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { leerEntregasConsulta } from '../entregas-consulta'
import { detalleUnidadesEntregadasDelDia, origenSalidaArqueo } from '../unidades-entregadas-dia'

const d28 = new Date('2026-12-28T00:00:00-05:00')
const d29 = new Date('2026-12-29T00:00:00-05:00')
const d30 = new Date('2026-12-30T00:00:00-05:00')
const ayer = { desde: d28, hasta: d29 }, hoy = { desde: d29, hasta: d30 }
const fechaEntrega = new Date('2026-12-29T16:12:47-05:00')
const en = (d: Date, r: { gte?: Date; lt?: Date; not?: null }) =>
  (!r.gte || d >= r.gte) && (!r.lt || d < r.lt)
function hecho(id: string, cantidad: number, mision = 'mision', fecha = fechaEntrega, previa = 0, huella: string | null = null) {
  return { id: `hecho-${mision}-${id}`, eventoId: `cierre:${mision}:${id}`, huella,
    entregadoAt: fecha, createdAt: new Date(+fecha+10), lineas: [{ producto: 'PACA_AGUA', cantidad, cantidadPrevia: previa, precioCents: 230000 }] }
}
function pedido(id: string, cantidad: number, eventos = [hecho(id,cantidad)]) {
  return { id, numero: 101, fecha: new Date(+d28 + 10000), entregadoAt: fechaEntrega,
    canal: 'DOMICILIO', origen: 'PEDIDO', estadoEntrega: 'ENTREGADO', entregadoPorId: null, embarqueId: 'mision' as string|null,
    cPacaAguaEnt: cantidad, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0,
    items: [{ producto: 'PACA_AGUA', cantPedido: cantidad, cantEntrega: cantidad, cantRegaloPedido: 0, cantRegaloEntrega: 0 }],
    entregasExigibles: eventos, _count: { ajustesCantidad: 0, reduccionesComerciales: 0 } }
}
function audit(id: string, cantidad: number, fecha: Date, eventoId: string | null = null) {
  return { id: 'aud-'+id, registroId: id, fecha, usuarioId: 'admin',
    datos: JSON.stringify({ accion: 'ENTREGA_OFICINA', consultaEntrega: { version: 1, fecha: fecha.toISOString(),
      eventoEntregaId: eventoId, repartidorId: null, embarqueSalidaId: eventoId ? 'mision' : null,
      cantidades: [{ producto: 'PACA_AGUA', cantidad }] } }) }
}
function mock(pedidos: ReturnType<typeof pedido>[], auditorias: ReturnType<typeof audit>[] = [],
  previas: Array<{registroId:string;datos:string}> = [], movimientos: Array<{id:string;producto:string;cantidad:number;metadata:Record<string,unknown>;createdAt:Date;embarqueId:string;embarque:{trabajadorId:string}}> = []) {
  // La consulta se evalúa contra el WHERE real: no devolver los pedidos del
  // día erróneo por un mock que ignore filtros o rangos.
  const match = (p: ReturnType<typeof pedido>, w: Record<string, unknown>): boolean => {
    if (w.id && !(w.id as { in: string[] }).in.includes(p.id)) return false
    if (w.OR && !(w.OR as Record<string,unknown>[]).some(x => match(p,x))) return false
    if (w.fecha && !en(p.fecha,w.fecha as Parameters<typeof en>[1])) return false
    if (w.entregadoAt && !en(p.entregadoAt,w.entregadoAt as Parameters<typeof en>[1])) return false
    if (w.entregasExigibles) {
      const some = (w.entregasExigibles as {some: {entregadoAt?: Parameters<typeof en>[1]}}).some
      if (!p.entregasExigibles.some(e=>e.eventoId.startsWith('cierre:') && e.huella===null &&
        (!some.entregadoAt || en(e.entregadoAt,some.entregadoAt)))) return false
    }
    return true
  }
  return { pedido: {findMany: vi.fn(async ({where}) => pedidos.filter(p=>match(p,where)))},
    historial: {findMany:vi.fn(async ({where}) => {
      if(where.accion==='ACUMULADO_SALIDA_MISION') return previas.filter(a=>where.registroId.in.includes(a.registroId))
      return auditorias.filter(a=>(!where.registroId || where.registroId.in.includes(a.registroId)) &&
        (!where.AND || where.AND.every((x:{OR?:Array<{fecha?:Parameters<typeof en>[1];datos?:{contains:string}}>})=>!x.OR || x.OR.some(y=>
          (y.fecha&&en(a.fecha,y.fecha)) || (y.datos&&a.datos.includes(y.datos.contains))))))
    })},
    embarqueMovimiento: {findMany:vi.fn(async ({where})=>movimientos.filter(m=>
      (!where.createdAt || en(m.createdAt,where.createdAt)) &&
      (!where.OR || where.OR.some((x:{metadata:{equals:string}})=>x.metadata.equals===m.metadata.pedidoId))))},
  } as unknown as Prisma.TransactionClient
}
describe('#1241: hechos de conciliación por jornada sin recrear entregas',()=>{
  it('tres órdenes de ayer entregadas hoy: 72 ayer, 60 hoy',async()=>{
    const directa={...pedido('directa',12,[]),embarqueId:null,entregadoAt:new Date(+d28+1000)}
    const db = mock([directa,pedido('1',10),pedido('2',30),pedido('3',20)],[audit('directa',12,directa.entregadoAt)])
    const a=await detalleUnidadesEntregadasDelDia(db,ayer), b=await detalleUnidadesEntregadasDelDia(db,hoy)
    expect(a.unidades.agua).toBe(12); expect(84-a.unidades.agua).toBe(72)
    expect(b.unidades.agua).toBe(60); expect(a.unidades.agua+b.unidades.agua).toBe(72); expect(b.unidades.aproximados).toEqual([])
    expect(b.detalle.every(x=>x.embarqueSalidaId==='mision')).toBe(true)
    expect(await leerEntregasConsulta(db,{ids:['1']})).toEqual([expect.objectContaining({fuente:'EXIGIBLE_CIERRE',embarqueId:'mision',embarqueSalidaId:'mision',repartidorId:null,cantidades:[{producto:'PACA_AGUA',cantidad:10,cantidadRegalo:0}]})])
  })
  it('dos conciliaciones en días diferentes no dependen de la fecha de última entrega',async()=>{
    const antes = new Date(+d28 + 3600000)
    const db=mock([{...pedido('p',16,[hecho('p',6,'m1',antes),hecho('p',10,'m2',fechaEntrega,6)]),embarqueId:'m2'}],[],
      [{registroId:'p',datos:JSON.stringify({embarqueId:'m1',acumulado:{cPacaAguaEnt:6}})}])
    expect((await detalleUnidadesEntregadasDelDia(db,ayer)).unidades.agua).toBe(6)
    expect((await detalleUnidadesEntregadasDelDia(db,hoy)).unidades.agua).toBe(10)
  })
  it('conserva parcial de Pedidos y concilia solo el delta de la misión',async()=>{
    const antes=new Date(+d28+3600000)
    const db=mock([pedido('p',15,[hecho('p',10,'mision',fechaEntrega,5)])],[audit('p',5,antes)])
    expect((await detalleUnidadesEntregadasDelDia(db,ayer)).unidades.agua).toBe(5)
    expect((await detalleUnidadesEntregadasDelDia(db,hoy)).unidades.agua).toBe(10)
  })
  it('no duplica una auditoría con la misma identidad exacta',async()=>{
    const db=mock([pedido('p',10)],[audit('p',10,fechaEntrega,'cierre:mision:p')])
    expect((await detalleUnidadesEntregadasDelDia(db,hoy)).unidades.agua).toBe(10)
    expect(await leerEntregasConsulta(db,{ids:['p']})).toHaveLength(1)
  })
  it('el movimiento con identidad exacta es un espejo, no otra entrega',async()=>{
    const movimiento={id:'mov',producto:'PACA_AGUA',cantidad:10,metadata:{pedidoId:'p',captura:'ENTREGA_PEDIDO',eventoEntregaId:'cierre:mision:p'},createdAt:fechaEntrega,embarqueId:'mision',embarque:{trabajadorId:'r'}}
    const db=mock([pedido('p',10)],[],[],[movimiento])
    const hechos=await leerEntregasConsulta(db,{ids:['p']})
    expect(hechos).toHaveLength(1); expect(hechos[0].fuente).toBe('MOVIMIENTO')
    expect((await detalleUnidadesEntregadasDelDia(db,hoy)).unidades.agua).toBe(10)
  })
  it('una auditoría sin identidad no se deduplica por coincidencia de hora y cantidad',async()=>{
    const db=mock([pedido('p',10)],[audit('p',10,fechaEntrega)])
    const hechos=await leerEntregasConsulta(db,{ids:['p']})
    expect(hechos.some(h=>h.incompleto)).toBe(true)
    expect(hechos.filter(h=>h.cantidades!==null)).toHaveLength(0)
  })
  it('la clave sin vínculo actual ni snapshot anterior no prueba misión',async()=>{
    const db=mock([{...pedido('p',10),embarqueId:'otra'}])
    expect((await leerEntregasConsulta(db,{ids:['p']})).some(h=>h.fuente==='EXIGIBLE_CIERRE')).toBe(false)
  })
  it('la cantidad previa discordante no certifica un hecho aunque el total cuadre',async()=>{
    const db=mock([pedido('p',10,[hecho('p',10,'mision',fechaEntrega,5)])])
    expect((await leerEntregasConsulta(db,{ids:['p']})).some(h=>h.incompleto)).toBe(true)
  })
  it('medianoche Bogotá pertenece exclusivamente a la jornada nueva',async()=>{
    const db=mock([pedido('p',10,[hecho('p',10,'mision',d29)])])
    expect((await detalleUnidadesEntregadasDelDia(db,ayer)).unidades.agua).toBe(0)
    expect((await detalleUnidadesEntregadasDelDia(db,hoy)).unidades.agua).toBe(10)
  })
  it('no presume regalo entregado a partir de cierre comercial',async()=>{
    const p=pedido('p',10); p.items[0].cantRegaloPedido=1;p.items[0].cantRegaloEntrega=1
    const hechos=await leerEntregasConsulta(mock([p]),{ids:['p']})
    expect(hechos.some(h=>h.incompleto)).toBe(true)
  })
  it('un offlineId con prefijo de cierre y huella de comando no acredita misión',async()=>{
    const db=mock([pedido('p',10,[hecho('p',10,'mision',fechaEntrega,0,'hash-comando')])])
    const hechos=await leerEntregasConsulta(db,{ids:['p']})
    expect(hechos.some(h=>h.fuente==='EXIGIBLE_CIERRE')).toBe(false)
    expect(hechos.some(h=>h.incompleto)).toBe(true)
  })
  it('un hecho con cantidades que no suman todo conserva la incertidumbre',async()=>{
    const db=mock([pedido('p',15,[hecho('p',10,'mision',fechaEntrega,5)])])
    const hechos=await leerEntregasConsulta(db,{ids:['p']})
    expect(hechos.some(h=>h.incompleto)).toBe(true)
  })
})

describe('#1409 procedencia de gestión y evidencia de salida sin misión',()=>{
  function oficina(id:string,cantidad:number,extra:Record<string,unknown>,detalleExtra:Record<string,unknown>={}){
    const a=audit(id,cantidad,fechaEntrega)
    const d=JSON.parse(a.datos)
    delete d.consultaEntrega.embarqueSalidaId
    return {...a,datos:JSON.stringify({...d,...extra,consultaEntrega:{...d.consultaEntrega,...detalleExtra}})}
  }
  it('14 registros de oficina sin embarque conservan 115 pacas y no cambian la evidencia física',async()=>{
    const cantidades=[4,2,10,4,4,6,5,20,10,15,6,4,5,20]
    const ps=cantidades.map((n,i)=>({...pedido('p'+i,n,[]),embarqueId:i===0?'mision':null}))
    const db=mock(ps,cantidades.map((n,i)=>oficina('p'+i,n,{saleDeEmbarqueId:null})))
    const r=await detalleUnidadesEntregadasDelDia(db,hoy)
    expect(r.unidades.agua).toBe(115)
    expect((await detalleUnidadesEntregadasDelDia(db,ayer)).unidades.agua).toBe(0)
    expect(r.detalle.every(e=>e.origenGestion==='PEDIDOS'&&e.embarqueSalidaId===undefined&&origenSalidaArqueo(e)===null)).toBe(true)
  })
  it('ausente, misión previa no nula, evento o misión contradictoria mantienen origen físico desconocido',async()=>{
    const casos=[oficina('a',1,{}),oficina('b',1,{saleDeEmbarqueId:'mision'}),
      oficina('c',1,{saleDeEmbarqueId:null},{eventoEntregaId:'evento'}),
      oficina('d',1,{saleDeEmbarqueId:null},{embarqueId:'mision'})]
    const db=mock(casos.map(c=>pedido(c.registroId,1,[])),casos)
    const r=await detalleUnidadesEntregadasDelDia(db,hoy)
    expect(r.unidades.agua).toBe(4)
    expect(r.detalle.every(e=>e.origenGestion==='PEDIDOS'&&origenSalidaArqueo(e)===undefined)).toBe(true)
  })
  it('venta rápida con captura explícita no ligada a embarque y cierre físico se cuentan una vez',async()=>{
    const a=oficina('rapida',6,{accion:'ENTREGA'},{origenGestion:'PEDIDOS',sinEmbarqueAlRegistrar:true})
    const db=mock([{...pedido('rapida',6,[]),embarqueId:null},pedido('ruta',10)],[a])
    const r=await detalleUnidadesEntregadasDelDia(db,hoy)
    expect(r.unidades.agua).toBe(16)
    expect(r.detalle.find(e=>e.pedidoId==='rapida')).toMatchObject({origenGestion:'PEDIDOS',sinEmbarqueAlRegistrar:true,cantidad:6})
    expect(r.detalle.find(e=>e.pedidoId==='ruta')).toMatchObject({origenGestion:'EMBARQUES',embarqueSalidaId:'mision',cantidad:10})
  })
})
