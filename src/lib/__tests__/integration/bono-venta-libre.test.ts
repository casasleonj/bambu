// P0: venta en ruta permite BONO únicamente respaldado por saldo real, no excedente inventado.
import { randomUUID } from 'node:crypto'
import { describe,it,expect,beforeAll,afterAll,vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db,resetAndSeed,disconnect,getAdminUser } from './setup'
import { POST as venta } from '@/app/api/pedidos/venta-libre/route'
import { verificarConsumoBonoPago } from '@/lib/bono-saldo-favor'
const auth=vi.hoisted(()=>({user:{id:'',role:'ADMIN'}}))
vi.mock('@/lib/auth',()=>({auth:vi.fn(async()=>({...auth,expires:'2099-01-01T00:00:00Z'}))}))
vi.mock('next/cache',()=>({unstable_cache:<A extends unknown[],R>(fn:(...a:A)=>R)=>fn,revalidateTag:vi.fn()}))
vi.mock('@/lib/realtime',()=>({publishRealtimeEvent:vi.fn().mockResolvedValue(undefined)}))
const cliente=(saldoFavor=0)=>db.cliente.create({data:{nombre:'QA BONO ruta',telefono:randomUUID(),activo:true,direccion:'Calle QA',verificado:true,saldoFavor,limitePedidosFiados:20}})
const saldo=async(id:string)=>Number((await db.cliente.findUniqueOrThrow({where:{id}})).saldoFavor)
async function mision(){const t=await db.trabajador.create({data:{nombre:'QA',rol:'REPARTIDOR',usaMoto:true}});return db.embarque.create({data:{trabajadorId:t.id,estado:'EN_RUTA',fecha:new Date(),pacasAgua:5,productos:{create:[{producto:'PACA_AGUA',cargadas:5}]},cargas:{create:[{productos:{create:[{producto:'PACA_AGUA',cantidad:5}]}}]}}})}
const cuerpo=(clienteId:string,embarqueId:string,pagos:{metodo:string,monto:number}[])=>({clienteId,embarqueId,offlineId:randomUUID(),gpsLat:6.2,gpsLng:-75.5,fotoEntrega:'qa-foto-sintetica.jpg',items:[{producto:'PACA_AGUA',cantidad:1}],pagos})
const post=(body:unknown)=>venta(new NextRequest('http://localhost/api/pedidos/venta-libre',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
const bono=(monto=2800)=>({metodo:'BONO',monto})
const cash=(monto:number)=>({metodo:'EFECTIVO',monto})
describe('BONO en venta libre identificada y anónima',()=>{
  beforeAll(async()=>{await resetAndSeed();auth.user.id=(await getAdminUser()).id})
  afterAll(disconnect)
  it.each([0,1000])('saldo insuficiente %s no crea venta ni pago',async initial=>{
    const c=await cliente(initial), e=await mision(), body=cuerpo(c.id,e.id,[bono()])
    const r=await post(body);expect(r.status,JSON.stringify(await r.clone().json())).toBe(409);expect((await r.json()).error.code).toBe('SALDO_FAVOR_INSUFICIENTE')
    expect(await db.pedido.count({where:{offlineId:body.offlineId}})).toBe(0);expect(await saldo(c.id)).toBe(initial)
  })
  it('sin cliente rechaza BONO incluso con saldo compartido',async()=>{
    const id='CONSUMIDOR_FINAL', e=await mision(), initial=await saldo(id), body=cuerpo(id,e.id,[bono()])
    const r=await post(body);expect(r.status,JSON.stringify(await r.clone().json())).toBe(422);expect((await r.json()).error.code).toBe('BONO_SIN_CLIENTE')
    expect(await db.pedido.count({where:{offlineId:body.offlineId}})).toBe(0);expect(await saldo(id)).toBe(initial)
  })
  it('BONO excedente no incrementa saldo a favor',async()=>{
    const c=await cliente(6000),e=await mision(),body=cuerpo(c.id,e.id,[bono(3000)])
    const r=await post(body);expect(r.status,JSON.stringify(await r.clone().json())).toBe(422);expect((await r.json()).error.code).toBe('BONO_EXCEDE_TOTAL')
    expect(await saldo(c.id)).toBe(6000);expect(await db.pedido.count({where:{offlineId:body.offlineId}})).toBe(0)
  })
  it.each([[2800,0],[1300,1500]])('bono %s + efectivo %s consume crédito y conserva medios en un único replay',async(credito,efectivo)=>{
    const c=await cliente(5000),e=await mision(),body=cuerpo(c.id,e.id,[bono(credito),...(efectivo?[cash(efectivo)]:[])])
    for(let i=0;i<2;i++){const r=await post(body);expect(r.status,JSON.stringify(await r.clone().json())).toBe(201)}
    const p=await db.pedido.findUniqueOrThrow({where:{offlineId:body.offlineId},include:{pagos:true}})
    expect(Number(p.totalPagado)).toBe(2800);expect(Number(p.saldo)).toBe(0);expect(await saldo(c.id)).toBe(5000-credito)
    expect(p.pagos.map(pg=>[pg.metodo,Number(pg.monto)]).sort()).toEqual([['BONO',credito],...(efectivo?[['EFECTIVO',efectivo]]:[])])
    expect(await verificarConsumoBonoPago(db,{...p.pagos.find(pg=>pg.metodo==='BONO')!,clienteId:c.id})).toBe(true)
  })
  it('dos ventas simultáneas sólo pueden gastar el saldo una vez',async()=>{
    const c=await cliente(2800),a=await mision(),b=await mision()
    const r=await Promise.all([post(cuerpo(c.id,a.id,[bono()])),post(cuerpo(c.id,b.id,[bono()]))]);expect(r.map(r=>r.status).sort()).toEqual([201,409]);expect(await saldo(c.id)).toBe(0)
    expect(await db.pedido.count({where:{clienteId:c.id}})).toBe(1)
  })
})
