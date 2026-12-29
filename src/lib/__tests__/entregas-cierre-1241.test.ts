import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { leerEntregasConsulta } from '../entregas-consulta'
import { detalleUnidadesEntregadasDelDia } from '../unidades-entregadas-dia'

const d28 = new Date('2026-12-28T00:00:00-05:00')
const d29 = new Date('2026-12-29T00:00:00-05:00')
const d30 = new Date('2026-12-30T00:00:00-05:00')
const ayer = { desde: d28, hasta: d29 }, hoy = { desde: d29, hasta: d30 }
const fechaEntrega = new Date('2026-12-29T16:12:47-05:00')
const en = (d: Date, r: { gte?: Date; lt?: Date; not?: null }) =>
  (!r.gte || d >= r.gte) && (!r.lt || d < r.lt)
function hecho(id: string, cantidad: number, mision = 'mision', fecha = fechaEntrega, previa = 0, huella: string | null = null) {
  return { id: `hecho-${mision}-${id}`, eventoId: `cierre:${mision}:${id}`, huella,
    entregadoAt: fecha, lineas: [{ producto: 'PACA_AGUA', cantidad, cantidadPrevia: previa, precioCents: 230000 }] }
}
function pedido(id: string, cantidad: number, eventos = [hecho(id,cantidad)]) {
  return { id, numero: 101, fecha: new Date(+d28 + 10000), entregadoAt: fechaEntrega,
    canal: 'DOMICILIO', origen: 'PEDIDO', estadoEntrega: 'ENTREGADO', entregadoPorId: null,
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
function mock(pedidos: ReturnType<typeof pedido>[], auditorias: ReturnType<typeof audit>[] = []) {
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
    historial: {findMany:vi.fn(async ({where}) => auditorias.filter(a=>!where.registroId || where.registroId.in.includes(a.registroId)))},
    embarqueMovimiento: {findMany:vi.fn(async ()=>[])},
  } as unknown as Prisma.TransactionClient
}
describe('#1241: hechos de conciliación por jornada sin recrear entregas',()=>{
  it('tres órdenes de ayer entregadas hoy: 72 ayer, 60 hoy',async()=>{
    const db = mock([pedido('1',10),pedido('2',30),pedido('3',20)])
    const a=await detalleUnidadesEntregadasDelDia(db,ayer), b=await detalleUnidadesEntregadasDelDia(db,hoy)
    expect(a.unidades.agua).toBe(0); expect(72-a.unidades.agua).toBe(72)
    expect(b.unidades.agua).toBe(60); expect(b.unidades.aproximados).toEqual([])
    expect(b.detalle.every(x=>x.embarqueSalidaId==='mision')).toBe(true)
    expect(await leerEntregasConsulta(db,{ids:['1']})).toEqual([expect.objectContaining({fuente:'EXIGIBLE_CIERRE',embarqueId:'mision',embarqueSalidaId:'mision',repartidorId:null,cantidades:[{producto:'PACA_AGUA',cantidad:10,cantidadRegalo:0}]})])
  })
  it('dos conciliaciones en días diferentes no dependen de la fecha de última entrega',async()=>{
    const antes = new Date(+d28 + 3600000)
    const db=mock([pedido('p',16,[hecho('p',6,'m1',antes),hecho('p',10,'m2',fechaEntrega,6)])])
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
