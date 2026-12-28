// P0 BONO: no crear dinero sintético, débito real/atestación y replay en escritores generales.
import { randomUUID } from 'node:crypto'
import { describe,it,expect,beforeAll,afterAll,vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db,resetAndSeed,disconnect,getAdminUser } from './setup'
import { POST as entrega } from '@/app/api/pedidos/[id]/entrega/route'
import { POST as crear } from '@/app/api/pedidos/route'
import { POST as preview } from '@/app/api/pedidos/preview/route'
import { idConsumoBonoPago, verificarConsumoBonoPago } from '@/lib/bono-saldo-favor'
import { AnularPedidoUseCase } from '@/modules/pedidos/application/use-cases/AnularPedidoUseCase'
import { PrismaPedidoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPedidoRepository'
import { PrismaFacturaRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaFacturaRepository'
import { PrismaNotaCreditoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaNotaCreditoRepository'
import { PrismaTransactionManager } from '@/modules/pedidos/infrastructure/transactions/PrismaTransactionManager'

const auth=vi.hoisted(()=>({user:{id:'',role:'ADMIN'}}))
vi.mock('@/lib/auth',()=>({auth:vi.fn(async()=>({...auth,expires:'2099-01-01T00:00:00Z'}))}))
vi.mock('next/cache',()=>({unstable_cache:<A extends unknown[],R>(fn:(...a:A)=>R)=>fn,revalidateTag:vi.fn()}))
vi.mock('@/lib/realtime',()=>({publishRealtimeEvent:vi.fn().mockResolvedValue(undefined)}))
vi.mock('@/lib/notifications/notify-event',()=>({notifyEvent:vi.fn().mockResolvedValue(undefined)}))
vi.mock('@/lib/push',()=>({sendPushToUser:vi.fn().mockResolvedValue(undefined)}))
const req=(path:string,body:unknown)=>new NextRequest('http://localhost'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
const cliente=(saldoFavor=0)=>db.cliente.create({data:{nombre:'QA BONO',telefono:randomUUID(),activo:true,direccion:'Calle QA',verificado:true,saldoFavor,limitePedidosFiados:20}})
const credito=async(id:string)=>Number((await db.cliente.findUniqueOrThrow({where:{id}})).saldoFavor)
const pedido=async(id:string)=>db.pedido.findUniqueOrThrow({where:{id},include:{pagos:true}})
const crearBody=(clienteId:string,pagos:{metodo:string,monto:number}[]=[],offlineId=randomUUID())=>({clienteId,canal:'DOMICILIO',origen:'PEDIDO',items:[{producto:'PACA_AGUA',cantidad:1}],pagos,offlineId})
async function ruta(clienteId:string){
  const t=await db.trabajador.create({data:{nombre:'QA',rol:'REPARTIDOR',usaMoto:true}})
  const e=await db.embarque.create({data:{trabajadorId:t.id,estado:'EN_RUTA',fecha:new Date(),productos:{create:[{producto:'PACA_AGUA',cargadas:1}]}}})
  const p=await db.pedido.create({data:{clienteId,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',total:2300,totalPagado:0,saldo:2300,cPacaAguaPed:1,precioPacaAgua:2300,estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',items:{create:[{producto:'PACA_AGUA',cantPedido:1,precio:2300,subtotal:2300}]}}})
  await db.factura.create({data:{numero:'QA-BONO-'+randomUUID(),clienteId,pedidoId:p.id,subtotal:2300,total:2300,saldo:2300,montoPagado:0,estado:'EMITIDA'}})
  return {p,e}
}
const cobrar=(x:Awaited<ReturnType<typeof ruta>>,pagos:{metodo:string,monto:number}[],offlineId=randomUUID())=>entrega(req('/api/pedidos/'+x.p.id+'/entrega',{itemsEntregados:[{producto:'PACA_AGUA',cantidad:1}],pagos,embarqueId:x.e.id,embarqueEntregaId:x.e.id,offlineId}),{params:Promise.resolve({id:x.p.id})})
const bono=(monto=2300)=>({metodo:'BONO',monto})
const cash=(monto:number)=>({metodo:'EFECTIVO',monto})
describe('BONO en creación y entrega genérica',()=>{
  beforeAll(async()=>{await resetAndSeed();auth.user.id=(await getAdminUser()).id})
  afterAll(disconnect)
  it.each([0,1000,2300,5000])('creación con saldo %s rechaza BONO manual, incluso mixto/excedente, sin crear crédito ni fila',async(saldo)=>{
    const c=await cliente(saldo)
    for(const pagos of [[bono(3000)],[cash(100),bono(2200)]]){
      const body=crearBody(c.id,pagos)
      for(const [handler,path] of [[crear,'/api/pedidos'],[preview,'/api/pedidos/preview']] as const){
        const r=await handler(req(path,body));expect(r.status,JSON.stringify(await r.clone().json())).toBe(422);expect((await r.json()).error.code).toBe('BONO_MANUAL_NO_ADMITIDO')
      }
      expect(await db.pedido.count({where:{clienteId:c.id}})).toBe(0);expect(await credito(c.id)).toBe(saldo)
      expect(await db.ingresoSaldoFavor.count({where:{clienteId:c.id}})).toBe(0)
    }
  })
  it('creación legítima consume el saldo automático y reenvío histórico no lo debita otra vez',async()=>{
    const c=await cliente(5000), body=crearBody(c.id)
    const a=await crear(req('/api/pedidos',body));expect(a.status,JSON.stringify(await a.clone().json())).toBe(201)
    const p=await db.pedido.findFirstOrThrow({where:{clienteId:c.id}})
    expect(Number(p.totalPagado)).toBe(Number(p.total));expect(await credito(c.id)).toBe(5000-Number(p.total))
    const b=await crear(req('/api/pedidos',body));expect(b.ok,JSON.stringify(await b.clone().json())).toBe(true)
    expect(await db.pedido.count({where:{clienteId:c.id}})).toBe(1);expect(await credito(c.id)).toBe(5000-Number(p.total))
  })
  it.each([0,1000])('entrega genérica con saldo insuficiente %s revierte producto, dinero y factura',async(saldo)=>{
    const c=await cliente(saldo), x=await ruta(c.id)
    const r=await cobrar(x,[bono()]);expect(r.status,JSON.stringify(await r.clone().json())).toBe(409);expect((await r.json()).error.code).toBe('SALDO_FAVOR_INSUFICIENTE')
    const p=await pedido(x.p.id);expect(p.estadoEntrega).toBe('EN_RUTA');expect(p.cPacaAguaEnt).toBe(0);expect(Number(p.saldo)).toBe(2300);expect(p.pagos).toHaveLength(0)
    expect(await credito(c.id)).toBe(saldo);expect(Number((await db.factura.findFirstOrThrow({where:{pedidoId:x.p.id}})).saldo)).toBe(2300)
  })
  it('entrega exacta consume una vez bajo replay y restitución por anulación',async()=>{
    const c=await cliente(2300), x=await ruta(c.id), ref=randomUUID()
    for(let i=0;i<2;i++) {const r=await cobrar(x,[bono()],ref);expect(r.ok,JSON.stringify(await r.clone().json())).toBe(true)}
    const p=await pedido(x.p.id);expect(p.cPacaAguaEnt).toBe(1);expect(Number(p.saldo)).toBe(0);expect(p.pagos).toHaveLength(1);expect(await credito(c.id)).toBe(0)
    expect(await verificarConsumoBonoPago(db,{...p.pagos[0],clienteId:c.id})).toBe(true)
    expect(await db.historial.count({where:{id:idConsumoBonoPago(p.pagos[0].id)}})).toBe(1)
    const uc=new AnularPedidoUseCase(new PrismaPedidoRepository(),new PrismaFacturaRepository(),new PrismaNotaCreditoRepository(),new PrismaTransactionManager())
    const offlineId=randomUUID();const input={pedidoId:p.id,motivo:'QA restitución',offlineId,actorId:auth.user.id}
    expect((await uc.execute(input)).saldoFavorBonoRestituido).toBe(2300);expect((await uc.execute(input)).deduped).toBe(true);expect(await credito(c.id)).toBe(2300)
  })
  it('mixto BONO+efectivo: solo consume crédito real y conserva ambos medios',async()=>{
    const c=await cliente(2000),x=await ruta(c.id)
    const r=await cobrar(x,[bono(1300),cash(1000)]);expect(r.ok,JSON.stringify(await r.clone().json())).toBe(true)
    const p=await pedido(x.p.id);expect(Number(p.saldo)).toBe(0);expect(await credito(c.id)).toBe(700)
    expect(p.pagos.map(pg=>[pg.metodo,Number(pg.monto)]).sort()).toEqual([['BONO',1300],['EFECTIVO',1000]])
    expect(await verificarConsumoBonoPago(db,{...p.pagos.find(pg=>pg.metodo==='BONO')!,clienteId:c.id})).toBe(true)
  })
  it('dos entregas de un cliente compiten por único saldo: una sola se confirma',async()=>{
    const c=await cliente(2300),a=await ruta(c.id),b=await ruta(c.id)
    const r=await Promise.all([cobrar(a,[bono()]),cobrar(b,[bono()])]);expect(r.map(r=>r.status).sort()).toEqual([200,409]);expect(await credito(c.id)).toBe(0)
    const p=await Promise.all([pedido(a.p.id),pedido(b.p.id)]);expect(p.map(p=>p.cPacaAguaEnt).sort()).toEqual([0,1]);expect(p.flatMap(p=>p.pagos)).toHaveLength(1)
  })
})
