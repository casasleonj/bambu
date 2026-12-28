import type { Prisma } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { leerEntregasConsulta, requiereConciliacionEntrega } from '../entregas-consulta'

const fecha = new Date('2026-12-28T01:11:04.388Z')
const base = { accion: 'ENTREGA', estadoEntrega: 'ENTREGADO', estadoPago: 'PARCIAL' }
const canonica = (id='c', milis=0, cantidad=10, actor='asistente') => ({
  id, registroId:'p', usuarioId:actor, fecha:new Date(+fecha+milis),
  datos:JSON.stringify({...base, parcial:false, consultaEntrega:{version:1, fecha:fecha.toISOString(),
    embarqueSalidaId:'e', eventoEntregaId:id, repartidorId:'r', cantidades:[{producto:'PACA_AGUA',cantidad}]}}),
})
const resumen = (id='s', milis=6, extra:Record<string,unknown>={}, actor='asistente') => ({
  id, registroId:'p', usuarioId:actor, fecha:new Date(+fecha+milis), datos:JSON.stringify({...base,...extra}),
})
const leer = (auditorias:ReturnType<typeof canonica>[], acumulado=10) => leerEntregasConsulta({
  historial:{findMany:vi.fn().mockResolvedValue(auditorias)},
  embarqueMovimiento:{findMany:vi.fn().mockResolvedValue([])},
  pedido:{findMany:vi.fn().mockResolvedValue([{id:'p',canal:'DOMICILIO',origen:'PEDIDO',estadoEntrega:'ENTREGADO',fecha:new Date(+fecha-3600000),
    entregadoAt:fecha,entregadoPorId:null,items:[{producto:'PACA_AGUA',cantPedido:10,cantEntrega:acumulado}],_count:{ajustesCantidad:0,reduccionesComerciales:0}}])},
} as unknown as Prisma.TransactionClient,{ids:['p']})

describe('#1347 auditoría de resultado no duplica hechos de entrega',()=>{
  it('reproduce la pareja real de 6 ms, incluso desordenada',async()=>{
    const h=await leer([resumen(),canonica()]);expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({fuente:'AUDITORIA',embarqueSalidaId:'e',cantidades:[{producto:'PACA_AGUA',cantidad:10}]})
    expect(h.some(requiereConciliacionEntrega)).toBe(false)
  })
  it('el marcador futuro no añade una entrega, aun con retraso de la auditoría',async()=>{
    const h=await leer([canonica(),resumen('s',60000,{resumenEntrega:true,sinGps:true,gpsJustificacion:'QA'})]);expect(h).toHaveLength(1)
    expect(h.some(requiereConciliacionEntrega)).toBe(false)
  })
  it('un resumen marcado sin evidencia canónica conserva incertidumbre histórica',async()=>{
    const h=await leer([resumen('s',60000,{resumenEntrega:true})]);expect(h.some(requiereConciliacionEntrega)).toBe(true)
  })
  it.each([resumen('s',5000),resumen('s',6,{},'otro'),resumen('s',6,{parcial:true}),resumen('s',6,{estadoPago:'PAGADO'}),resumen('s',-6)])('no absorbe una auditoría distinta %j',async a=>{
    const h=await leer([canonica(),a]);expect(h.some(requiereConciliacionEntrega)).toBe(true)
  })
  it('si hay dos parejas posibles, no inventa identidad',async()=>{
    const h=await leer([canonica('c1',0,5),canonica('c2',2,5),resumen('s',6)]);expect(h.some(requiereConciliacionEntrega)).toBe(true)
  })
  it('si dos resúmenes legados coinciden con un hecho, conserva la duda',async()=>{
    const h=await leer([canonica(),resumen('s1',6),resumen('s2',7)]);expect(h.some(requiereConciliacionEntrega)).toBe(true)
  })
  it('cantidades canónicas insuficientes siguen por conciliar aun con espejo',async()=>{
    const h=await leer([canonica('c',0,6),resumen()]);expect(h.some(requiereConciliacionEntrega)).toBe(true)
  })
})
