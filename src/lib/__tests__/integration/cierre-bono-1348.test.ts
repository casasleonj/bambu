// #1348 — el cierre solo registra medios de dinero nuevo; BONO histórico sigue informativo.
import { randomUUID } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST as CERRAR } from '@/app/api/embarques/[id]/cerrar/route'
import { POST as PREVIEW } from '@/app/api/embarques/[id]/cerrar/preview/route'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { idConsumoBonoAbono, idConsumoBonoPago, OPERACION_CONSUMO_BONO } from '@/lib/bono-saldo-favor'
import type { CerrarEmbarqueInput } from '@/modules/embarques/application/dto'
import { POST as pagarFiado } from '@/app/api/pedidos/pagar-fiado/route'

const auth = vi.hoisted(()=>({user:{id:'',role:'ADMIN'}}))
vi.mock('@/lib/auth',()=>({auth:vi.fn(async()=>({...auth,expires:'2099-01-01T00:00:00Z'}))}))
vi.mock('next/cache',()=>({unstable_cache:<A extends unknown[],R>(fn:(...a:A)=>R)=>fn,revalidateTag:vi.fn()}))
vi.mock('@/lib/realtime',()=>({publishRealtimeEvent:vi.fn().mockResolvedValue(undefined)}))
vi.mock('@/lib/notifications/notify-event',()=>({notifyEvent:vi.fn().mockResolvedValue(undefined)}))
vi.mock('@/lib/push',()=>({sendPushToUser:vi.fn().mockResolvedValue(undefined)}))

const precio=2300
const cero={cPacaAguaEnt:0,cPacaHieloEnt:0,cBotellonFabEnt:0,cBotellonDomEnt:0,cBolsaAguaEnt:0,cBolsaHieloEnt:0}
const uc=()=>new CerrarEmbarqueUseCase(new PrismaEmbarqueRepository(),new PrismaGastoEmbarqueRepository(),new PrismaEmbarqueProductoRepository(),new PrismaTransactionManager(),auth.user.id,'ADMIN')
async function fixture(saldoFavor=0,clienteId?:string) {
  const c=clienteId?await db.cliente.findUniqueOrThrow({where:{id:clienteId}}):await db.cliente.create({data:{nombre:'QA BONO',telefono:randomUUID(),activo:true,direccion:'Calle QA',verificado:true,saldoFavor}})
  const t=await db.trabajador.create({data:{nombre:'QA BONO',rol:'REPARTIDOR',usaMoto:true}})
  const e=await db.embarque.create({data:{trabajadorId:t.id,fecha:new Date(),estado:'EN_RUTA',baseDinero:0,productos:{create:[{producto:'PACA_AGUA',cargadas:1}]}}})
  const p=await db.pedido.create({data:{clienteId:c.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',total:precio,totalPagado:0,saldo:precio,cPacaAguaPed:1,precioPacaAgua:precio,items:{create:[{producto:'PACA_AGUA',cantPedido:1,cantEntrega:0,precio,subtotal:precio}]}}})
  const input:CerrarEmbarqueInput={id:e.id,pedidos:[{pedidoId:p.id,entregado:'COMPLETO',productosEntregados:{...cero,cPacaAguaEnt:1},pagos:[{metodo:'BONO',monto:precio}]}],ventasLibres:[],productosRetorno:[{producto:'PACA_AGUA',devueltas:0,cambios:0,rotas:0}],dineroEntregado:0,offlineId:randomUUID()}
  return {c,e,p,input}
}
function req(input:CerrarEmbarqueInput,preview=false) {
  return new NextRequest('http://localhost/api/embarques/'+input.id+'/cerrar'+(preview?'/preview':''),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...input,pedidos:input.pedidos.map(p=>({...p,pagado:'COMPLETO'})),productos:input.productosRetorno})})
}
async function assertIntacto(x:Awaited<ReturnType<typeof fixture>>,credito:number) {
  const p=await db.pedido.findUniqueOrThrow({where:{id:x.p.id}})
  expect(p.estadoEntrega).toBe('EN_RUTA')
  expect(Number(p.totalPagado)).toBe(0)
  expect(Number(p.saldo)).toBe(precio)
  expect(p.cPacaAguaEnt).toBe(0)
  expect(Number((await db.cliente.findUniqueOrThrow({where:{id:x.c.id}})).saldoFavor)).toBe(credito)
  expect((await db.embarque.findUniqueOrThrow({where:{id:x.e.id}})).estado).toBe('EN_RUTA')
  expect(await db.pago.count({where:{pedidoId:x.p.id}})).toBe(0)
  expect(await db.factura.count({where:{pedidoId:x.p.id}})).toBe(0)
  expect(await db.pedido.count({where:{embarqueOrigenId:x.e.id,origen:'VENTA_LIBRE'}})).toBe(0)
  expect(await db.responsibilityCase.count({where:{embarqueId:x.e.id}})).toBe(0)
}
describe('#1348: no aceptar saldo a favor como dinero nuevo del cierre',()=>{
  beforeAll(async()=>{await resetAndSeed();auth.user.id=(await getAdminUser()).id})
  afterAll(disconnect)
  it.each([0,1000,2300,5000])('saldo inicial %s: preview y commit rechazan BONO sin mutaciones',async(saldo)=>{
    const x=await fixture(saldo)
    const params=Promise.resolve({id:x.e.id})
    for(const [handler,preview] of [[PREVIEW,true],[CERRAR,false]] as const){
      const r=await handler(req(x.input,preview),{params})
      expect(r.status,JSON.stringify(await r.clone().json())).toBe(409)
      expect((await r.json()).error.code).toBe('BONO_NO_ADMITIDO_CIERRE')
      await assertIntacto(x,saldo)
    }
  })
  it('mixto efectivo+BONO rechaza TODO, permite corregir el mismo intento y no duplica al reintentar',async()=>{
    const x=await fixture(5000)
    x.input.pedidos[0].pagos=[{metodo:'EFECTIVO',monto:1000},{metodo:'BONO',monto:1300}]
    await expect(uc().execute(x.input)).rejects.toThrow('BONO_NO_ADMITIDO_CIERRE')
    await assertIntacto(x,5000)
    x.input.pedidos[0].pagos=[{metodo:'EFECTIVO',monto:2300}]
    x.input.dineroEntregado=2300
    await uc().execute(x.input)
    expect((await uc().execute(x.input)).deduped).toBe(true)
    expect(await db.pago.count({where:{pedidoId:x.p.id}})).toBe(1)
    expect(Number((await db.cliente.findUniqueOrThrow({where:{id:x.c.id}})).saldoFavor)).toBe(5000)
  })
  it('BONO de venta libre ordinaria no crea pedido, pago ni gasto; incluso si pedido anterior tiene pago legítimo',async()=>{
    const x=await fixture(5000)
    x.input.pedidos[0].pagos=[{metodo:'EFECTIVO',monto:2300}]
    x.input.ventasLibres=[{clienteId:x.c.id,cPacaAgua:1,cPacaHielo:0,cBotellonDom:0,cBotellonFab:0,cBolsaAgua:0,cBolsaHielo:0,pagos:[{metodo:'BONO',monto:2300}]}]
    await expect(uc().execute(x.input)).rejects.toThrow('BONO_NO_ADMITIDO_CIERRE')
    await assertIntacto(x,5000)
  })
  it('dos embarques simultáneos del mismo cliente no gastan ni acreditan BONO',async()=>{
    const a=await fixture(2300)
    const b=await fixture(2300,a.c.id)
    const resultados=await Promise.allSettled([uc().execute(a.input),uc().execute(b.input)])
    for(const r of resultados){expect(r.status).toBe('rejected');if(r.status==='rejected') expect(String(r.reason)).toContain('BONO_NO_ADMITIDO_CIERRE')}
    await assertIntacto(a,2300)
    await assertIntacto(b,2300)
  })
  it('un BONO ya aplicado canónicamente no se cobra ni descuenta otra vez al conciliar ni en replay',async()=>{
    const x=await fixture(5000)
    // Entrega ya registrada en el viaje: el pago de saldo a favor lo hace Cartera.
    await db.pedido.update({where:{id:x.p.id},data:{estado:'ENTREGADO',estadoEntrega:'ENTREGADO',cPacaAguaEnt:1,entregadoAt:new Date()}})
    await db.pedidoItem.updateMany({where:{pedidoId:x.p.id},data:{cantEntrega:1}})
    await db.factura.create({data:{numero:'QA1348-'+randomUUID(),clienteId:x.c.id,pedidoId:x.p.id,subtotal:precio,total:precio,saldo:precio,montoPagado:0,estado:'EMITIDA'}})
    // El escritor canónico consume el saldo y deja evidencia de débito; no
    // se vuelve a anotar ese pago como dinero nuevo del embarque.
    const pago=await pagarFiado(new NextRequest('http://localhost/api/pedidos/pagar-fiado',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
      clienteId:x.c.id,metodo:'BONO',monto:precio,offlineId:randomUUID(),
    })}))
    expect(pago.status,JSON.stringify(await pago.clone().json())).toBe(200)
    expect(Number((await db.cliente.findUniqueOrThrow({where:{id:x.c.id}})).saldoFavor)).toBe(2700)
    const previo=await db.pago.findFirstOrThrow({where:{pedidoId:x.p.id,metodo:'BONO'}})
    // Dependiendo del modo espejo, la evidencia corresponde a Pago o Abono;
    // la ruta canónica #772 ya cubre ambos y restitución.
    const espejo=await db.abono.findFirst({where:{pagoOrigenId:previo.id}})
    const evidencia=await db.historial.findUniqueOrThrow({where:{id:espejo?idConsumoBonoAbono(espejo.id):idConsumoBonoPago(previo.id)}})
    expect(JSON.parse(evidencia.datos).operacion).toBe(OPERACION_CONSUMO_BONO)
    x.input.pedidos[0].productosEntregados={...cero}
    x.input.pedidos[0].pagos=[]
    await uc().execute(x.input)
    expect((await uc().execute(x.input)).deduped).toBe(true)
    expect(await db.pago.count({where:{pedidoId:x.p.id}})).toBe(1)
    expect(Number((await db.cliente.findUniqueOrThrow({where:{id:x.c.id}})).saldoFavor)).toBe(2700)
  })
})
