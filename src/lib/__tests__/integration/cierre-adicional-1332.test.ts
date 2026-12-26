// #1332 C2: extra vendido en la misma fila, sin mutar pedido ni compromisos.
import { randomUUID } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
const auth=vi.hoisted(()=>({user:{id:'',role:'ADMIN'}}))
vi.mock('@/lib/auth',()=>({auth:vi.fn(async()=>({...auth,expires:'2099-01-01T00:00:00Z'}))}))
vi.mock('next/cache',()=>({unstable_cache:<A extends unknown[],R>(fn:(...a:A)=>R)=>fn,revalidateTag:vi.fn()}))
vi.mock('@/lib/realtime',()=>({publishRealtimeEvent:vi.fn().mockResolvedValue(undefined)}))
vi.mock('@/lib/notifications/notify-event',()=>({notifyEvent:vi.fn().mockResolvedValue(undefined)}))
import {POST as cerrarHttp} from '@/app/api/embarques/[id]/cerrar/route'
import {POST as previewHttp} from '@/app/api/embarques/[id]/cerrar/preview/route'
import { testPrisma as db, resetAndSeed, disconnect, getAdminUser } from './setup'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import type { CerrarEmbarqueInput } from '@/modules/embarques/application/dto'

let actor: string
const uc = (userId=actor) => new CerrarEmbarqueUseCase(new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(), new PrismaEmbarqueProductoRepository(), new PrismaTransactionManager(), userId, 'ADMIN')
async function fixture(hielo = 2) {
  const t = await db.trabajador.create({ data: { nombre: `QA ${randomUUID()}`, rol: 'REPARTIDOR', usaMoto: true } })
  const e = await db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0,
    productos: { create: [{ producto: 'PACA_AGUA', cargadas: 5 }, { producto: 'PACA_HIELO', cargadas: hielo }] },
    cargas: { create: [{ productos: { create: [{ producto: 'PACA_AGUA', cantidad: 5 }, { producto: 'PACA_HIELO', cantidad: hielo }] } }] },
  } })
  const c = await db.cliente.create({ data: { nombre: 'Cliente QA', telefono: randomUUID(), direccion: 'Calle QA', activo: true, verificado: true } })
  const n = await db.negocio.create({ data: { clienteId: c.id, nombre: 'Tienda QA', preciosEspeciales: JSON.stringify({ DOMICILIO: { PACA_HIELO: 4000 } }) } })
  const p = await db.pedido.create({ data: { clienteId: c.id, negocioId: n.id, embarqueId: e.id, canal: 'DOMICILIO', origen: 'PEDIDO', estado: 'EN_RUTA', estadoEntrega: 'EN_RUTA', estadoPago: 'PENDIENTE', total: 12500, totalPagado: 0, saldo: 12500, cPacaAguaPed: 5, precioPacaAgua: 2500, items: { create: [{ producto: 'PACA_AGUA', cantPedido: 5, precio: 2500, subtotal: 12500 }] } } })
  const input = { id: e.id, pedidos: [{ pedidoId: p.id, entregado: 'COMPLETO' as const, productosEntregados: { cPacaAguaEnt: 5, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }, pagos: [{ metodo: 'EFECTIVO', monto: 12500 }] }], ventasLibres: [{ clienteId: c.id, negocioId: n.id, pedidoOrigenId: p.id, cPacaAgua: 0, cPacaHielo: 1, cBotellonFab: 0, cBotellonDom: 0, cBolsaAgua: 0, cBolsaHielo: 0, pagos: [{ metodo: 'NEQUI', monto: 4000 }], preciosAdicionalEsperados: [{ producto: 'PACA_HIELO', precio: 4000 }] }], productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 0, cambios: 0, rotas: 0 }, { producto: 'PACA_HIELO', devueltas: hielo - 1, cambios: 0, rotas: 0 }], dineroEntregado: 12500, offlineId: randomUUID() }
  return { e, c, n, p, input }
}
async function rechazar(input: CerrarEmbarqueInput, code: string) {
  await expect(uc().execute(input)).rejects.toThrow(code)
  expect((await db.embarque.findUniqueOrThrow({where:{id:input.id}})).estado).toBe('EN_RUTA')
  expect(await db.pedido.count({where:{embarqueOrigenId:input.id, origen:'VENTA_LIBRE'}})).toBe(0)
}
describe('#1332 C2 adicional de cierre', () => {
  beforeAll(async () => { await resetAndSeed(); actor=(await getAdminUser()).id })
  afterAll(disconnect)
  it('rechaza negocio distinto del mismo titular sin efectos', async () => {
    const x=await fixture(); const otro=await db.negocio.create({data:{clienteId:x.c.id,nombre:'Tienda distinta',preciosEspeciales:JSON.stringify({DOMICILIO:{PACA_HIELO:4000}})}})
    x.input.ventasLibres[0].negocioId=otro.id
    await rechazar(x.input,'ADICIONAL_ORIGEN_INVALIDO')
  })
  it('rechaza origen ajeno a misión incluso mismo titular', async () => {
    const x=await fixture(); const otro=await fixture()
    await db.pedido.update({where:{id:otro.p.id},data:{clienteId:x.c.id,negocioId:x.n.id}})
    x.input.ventasLibres[0].pedidoOrigenId=otro.p.id
    await rechazar(x.input,'ADICIONAL_ORIGEN_INVALIDO')
  })
  it('rechaza precio cotizado distinto antes de crear venta', async () => {
    const x=await fixture(); x.input.ventasLibres[0].preciosAdicionalEsperados[0].precio=3999
    await rechazar(x.input,'ADICIONAL_PRECIO_CAMBIO')
  })
  it('rechaza consumir más mercancía que la libre', async () => {
    const x=await fixture(1); x.input.ventasLibres[0].cPacaHielo=2
    x.input.ventasLibres[0].pagos[0].monto=8000
    await rechazar(x.input,'ADICIONAL_SIN_DISPONIBILIDAD')
  })
  it('dos adicionales no consumen las mismas unidades, ni se repite el origen', async()=>{
    const x=await fixture(2)
    x.input.ventasLibres.push({...x.input.ventasLibres[0]})
    await rechazar(x.input,'ADICIONAL_DUPLICADO')
  })
  it('venta libre ordinaria y adicional compiten por el mismo stock', async()=>{
    const x=await fixture(1)
    const otra={...x.input.ventasLibres[0]}
    const legacy={...otra,preciosAdicionalEsperados:undefined,pedidoOrigenId:undefined}
    await rechazar({...x.input,ventasLibres:[...x.input.ventasLibres,legacy]},'ADICIONAL_SIN_DISPONIBILIDAD')
  })
  it('cambio inferior a centavo del precio unitario requiere recotizar',async()=>{
    const x=await fixture();x.input.ventasLibres[0].preciosAdicionalEsperados[0].precio=4000.000001
    await rechazar(x.input,'ADICIONAL_PRECIO_CAMBIO')
  })
  it('BONO no habilita saldo a favor ficticio en adicional', async()=>{
    const x=await fixture();x.input.ventasLibres[0].pagos=[{metodo:'BONO',monto:4000}]
    await rechazar(x.input,'ADICIONAL_PAGO_INVALIDO')
  })
  it('replay C2 distinto no da falso éxito, tampoco con otro actor o sin marca',async()=>{
    const x=await fixture();await uc().execute(x.input)
    const alterado={...x.input,ventasLibres:[{...x.input.ventasLibres[0],pagos:[{metodo:'EFECTIVO',monto:4000}]}]}
    await expect(uc().execute(alterado)).rejects.toThrow('ADICIONAL_REPLAY_DISTINTO')
    await expect(uc('actor-qa-distinto').execute(x.input)).rejects.toThrow('ADICIONAL_REPLAY_DISTINTO')
    await expect(uc().execute({...x.input,ventasLibres:[]})).rejects.toThrow('ADICIONAL_REPLAY_DISTINTO')
    expect(await db.pedido.count({where:{pedidoOrigenId:x.p.id}})).toBe(1)
  })
  it('producto no habilitado en domicilio no se vende aunque exista precio',async()=>{
    const x=await fixture();await db.producto.update({where:{codigo:'PACA_HIELO'},data:{aplicaDomicilio:false}})
    try{await rechazar(x.input,'ADICIONAL_ORIGEN_INVALIDO')}finally{await db.producto.update({where:{codigo:'PACA_HIELO'},data:{aplicaDomicilio:true}})}
  })
  it('HTTP: preview, dos cierres concurrentes exactos, replay JSON tras respuesta perdida y otro actor',async()=>{
    const x=await fixture(); const a=await db.user.findUniqueOrThrow({where:{username:'asistente'}})
    auth.user.id=a.id;auth.user.role='ASISTENTE'
    const body={...x.input,pedidos:x.input.pedidos.map(p=>({...p,pagado:'COMPLETO'})),productos:x.input.productosRetorno}
    const request=(data:unknown,owner?:string)=>new NextRequest('http://localhost/api/embarques/'+x.e.id+'/cerrar',{method:'POST',headers:{'Content-Type':'application/json',...(owner?{'X-Bambu-Owner-Id':owner}:{})},body:JSON.stringify(data)})
    const params={params:Promise.resolve({id:x.e.id})}
    const prev=await previewHttp(request(body),params);expect(prev.status,JSON.stringify(await prev.clone().json())).toBe(200)
    const previo=await prev.json();expect(await db.pedido.count({where:{pedidoOrigenId:x.p.id}})).toBe(0)
    const exacto={...body,revisionConciliacion:previo.revisionConciliacion}
    const paralelo=await Promise.all([cerrarHttp(request(exacto,a.id),params),cerrarHttp(request(exacto,a.id),params)])
    expect(paralelo.map(r=>r.status)).toEqual([200,200]);const respuestas=await Promise.all(paralelo.map(r=>r.json()));expect(respuestas.filter(r=>r.deduped===true)).toHaveLength(1)
    const recuperado=await cerrarHttp(request(JSON.parse(JSON.stringify(exacto)),a.id),params);expect(recuperado.status).toBe(200);expect(await recuperado.json()).toMatchObject({deduped:true})
    auth.user.id=actor;auth.user.role='ADMIN';expect((await cerrarHttp(request(exacto,a.id),params)).status).toBe(403)
    const otroActor=await cerrarHttp(request(exacto),params);expect(otroActor.status).toBe(409);expect(await otroActor.json()).toMatchObject({error:{code:'ADICIONAL_REPLAY_DISTINTO'}})
    auth.user.id=(await db.user.findUniqueOrThrow({where:{username:'repartidor'}})).id;auth.user.role='REPARTIDOR';expect((await cerrarHttp(request(exacto),params)).status).toBe(403)
    expect(await db.pedido.count({where:{pedidoOrigenId:x.p.id}})).toBe(1)
  })
  it('preview no escribe; cierre crea hija y factura en cuenta correcta, replay sin duplicar', async () => {
    const x=await fixture()
    const previo=await uc().execute({...x.input,dryRun:true})
    expect(await db.pedido.count({where:{pedidoOrigenId:x.p.id}})).toBe(0)
    await uc().execute({...x.input,revisionConciliacion:previo.revisionConciliacion})
    await uc().execute({...x.input,revisionConciliacion:previo.revisionConciliacion})
    const hijo=await db.pedido.findFirstOrThrow({where:{pedidoOrigenId:x.p.id}})
    expect(hijo).toMatchObject({negocioId:x.n.id,clienteId:x.c.id,embarqueOrigenId:x.e.id,cPacaHieloEnt:1})
    expect(Number(hijo.total)).toBe(4000)
    expect(await db.pedido.count({where:{pedidoOrigenId:x.p.id}})).toBe(1)
    expect(await db.pago.count({where:{pedidoId:hijo.id}})).toBe(1)
    expect((await db.pago.findFirstOrThrow({where:{pedidoId:hijo.id}})).confirmacion).toBe('REPORTADO')
    expect(await db.embarqueMovimiento.aggregate({where:{embarqueId:x.e.id,tipo:'VENTA_RUTA',producto:'PACA_HIELO'},_sum:{cantidad:true}})).toMatchObject({_sum:{cantidad:1}})
    expect((await db.factura.findUniqueOrThrow({where:{pedidoId:hijo.id}})).negocioId).toBe(x.n.id)
    const padre=await db.pedido.findUniqueOrThrow({where:{id:x.p.id}})
    expect(Number(padre.total)).toBe(12500); expect(padre.cPacaHieloPed).toBe(0)
  })
})
