import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
vi.mock('next/cache',()=>({unstable_cache:(fn: (...args:unknown[])=>unknown)=>fn,revalidateTag:vi.fn()}))
const mockAuth=vi.fn()
vi.mock('@/lib/auth',()=>({auth:()=>mockAuth()}))
vi.mock('@/lib/realtime',()=>({publishRealtimeEvent:vi.fn().mockResolvedValue(undefined)}))
vi.mock('@/lib/push',()=>({sendPushToUser:vi.fn().mockResolvedValue(undefined)}))
import { GET as getRecibido } from '@/app/api/embarques/[id]/cerrar/recibido/route'
import { SalidasMisionService } from '@/modules/embarques/domain/services/salidas-mision.service'
import { mapCierreError } from '@/modules/embarques/presentation/cierre-http'
import { PUT } from '@/app/api/embarques/[id]/route'
import { RegistrarRecargaEmbarqueUseCase } from '@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase'
import { ACCION_ACUMULADO_SALIDA, ceroEntregado } from '@/lib/entregado-misiones-anteriores'
import { emptyStock } from '@/lib/embarque-capacidad'
import { setStockEstimadoHoy } from '@/lib/stock'
import { testPrisma as db,resetAndSeed,disconnect,getAdminUser } from './setup'
import { leerResumenFisicoEmbarques } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { calcularDisponibilidadFisicaPrisma } from '@/modules/embarques/domain/services/disponibilidad-fisica.service'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { FLAG_ENTREGA_VIVA } from '@/lib/entrega-fisica-viva'
let adminId:string,trabajadorId:string
const creada=new Date('2026-01-06T21:56:00Z'), anterior=new Date('2026-01-05T00:48:44Z'), registro=new Date('2026-01-05T00:48:45Z')
describe('#452 entrega anterior oficina sin regalo',()=>{
 beforeAll(async()=>{await resetAndSeed();adminId=(await getAdminUser()).id;trabajadorId=(await db.trabajador.findFirstOrThrow()).id;vi.stubEnv(FLAG_ENTREGA_VIVA,'')})
 afterAll(async()=>{vi.unstubAllEnvs();await disconnect()})
 it('82 pedidos con precio, 5 entregados antes de crear, 80 cargadas: debería quedar 3 libre',async()=>{
  const e=await db.embarque.create({data:{trabajadorId,createdById:adminId,fecha:creada,createdAt:creada,estado:'EN_RUTA',pacasAgua:80}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id,createdAt:creada,productos:{create:[{producto:'PACA_AGUA',cantidad:80}]}}})
  await db.embarqueProducto.create({data:{embarqueId:e.id,producto:'PACA_AGUA',cargadas:80}})
  await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto:'PACA_AGUA',cantidad:80,origen:'ALMACEN',destino:'VEHICULO',createdAt:creada}})
  const pedidos:{id:string;pendiente:number}[]=[]
  for(let i=0;i<5;i++){
    const cli=await db.cliente.create({data:{nombre:'QA sin regalo '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
    const cant=i===0?22:15,entrega=i===0?5:0,precio=2300
    const p=await db.pedido.create({data:{clienteId:cli.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',total:precio*cant,totalPagado:0,saldo:precio*cant,fecha:anterior,createdAt:new Date(+anterior-3600000),entregadoAt:entrega?anterior:null,cPacaAguaPed:cant,cPacaAguaEnt:entrega,items:{create:{producto:'PACA_AGUA',cantPedido:cant,cantEntrega:entrega,precio,subtotal:precio*cant}}}})
    pedidos.push({id:p.id,pendiente:cant-entrega})
    if(i===0)await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:adminId,fecha:registro,datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:anterior.toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:5}]}})}})
  }
  const r=(await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)!,w=await calcularDisponibilidadFisicaPrisma(db,e.id)
  expect(r.custodia?.PACA_AGUA).toBe(80);expect(r.disponibles?.PACA_AGUA).toBe(3);expect(w.disponible.PACA_AGUA).toBe(3)
  const input={id:e.id,offlineId:randomUUID(),pedidos:pedidos.map(p=>({pedidoId:p.id,entregado:'COMPLETO' as const,pagos:[],
    productosEntregados:{cPacaAguaEnt:p.pendiente,cPacaHieloEnt:0,cBotellonFabEnt:0,cBotellonDomEnt:0,cBolsaAguaEnt:0,cBolsaHieloEnt:0}})),
    productosRetorno:[{producto:'PACA_AGUA',devueltas:3,cambios:0,rotas:0}],dineroEntregado:0}
  const cerrar=()=>new CerrarEmbarqueUseCase(new PrismaEmbarqueRepository(),new PrismaGastoEmbarqueRepository(),
    new PrismaEmbarqueProductoRepository(),new PrismaTransactionManager(),adminId,'ADMIN')
  const previo=await cerrar().execute({...input,dryRun:true})
  expect(previo.discrepanciaTotal).toBe(0)
  expect((await db.embarque.findUniqueOrThrow({where:{id:e.id}})).estado).toBe('EN_RUTA')
  expect(await db.pago.count({where:{pedidoId:{in:pedidos.map(p=>p.id)}}})).toBe(0)
  const final=await cerrar().execute({...input,revisionConciliacion:previo.revisionConciliacion})
  expect(final.discrepanciaTotal).toBe(0)
  expect(await db.embarqueMovimiento.aggregate({where:{embarqueId:e.id,tipo:'ENTREGA',producto:'PACA_AGUA'},_sum:{cantidad:true}})).toMatchObject({_sum:{cantidad:77}})
  expect(await db.responsibilityCase.count({where:{embarqueId:e.id,tipo:'DISCREPANCIA_INVENTARIO'}})).toBe(0)
  expect(await db.pago.count({where:{pedidoId:{in:pedidos.map(p=>p.id)}}})).toBe(0)
  await expect(cerrar().execute({...input,revisionConciliacion:previo.revisionConciliacion})).resolves.toMatchObject({estado:'CERRADO'})
  expect(await db.embarqueMovimiento.aggregate({where:{embarqueId:e.id,tipo:'ENTREGA',producto:'PACA_AGUA'},_sum:{cantidad:true}})).toMatchObject({_sum:{cantidad:77}})
 })
 it('2 libres por evidencia previa: asignación concurrente admite solo dos, recarga y replay dan otras dos sin duplicar',async()=>{
  mockAuth.mockResolvedValue({user:{id:adminId,role:'ADMIN'},expires:'2099-01-01T00:00:00.000Z'})
  const t=await db.trabajador.create({data:{nombre:'QA prior '+randomUUID(),rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})
  const hoy=new Date(), anterior=new Date(+hoy-86400000), registro=new Date(+anterior+1000)
  const e=await db.embarque.create({data:{trabajadorId:t.id,createdById:adminId,fecha:hoy,createdAt:hoy,estado:'EN_RUTA',pacasAgua:5}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id,productos:{create:[{producto:'PACA_AGUA',cantidad:5}]}}})
  await db.embarqueProducto.create({data:{embarqueId:e.id,producto:'PACA_AGUA',cargadas:5}})
  await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto:'PACA_AGUA',cantidad:5,origen:'ALMACEN',destino:'VEHICULO'}})
  const pedido=async(cant:number,previas=0)=>{
   const cli=await db.cliente.create({data:{nombre:'QA prueba '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
   return db.pedido.create({data:{clienteId:cli.id,embarqueId:previas?e.id:null,canal:'DOMICILIO',origen:'PEDIDO',
    estado:previas?'EN_RUTA':'PENDIENTE',estadoEntrega:previas?'EN_RUTA':'PENDIENTE',estadoPago:'PENDIENTE',total:2300*cant,totalPagado:0,saldo:2300*cant,
    fecha:anterior,createdAt:new Date(+anterior-3600000),entregadoAt:previas?anterior:null,cPacaAguaPed:cant,cPacaAguaEnt:previas,
    items:{create:{producto:'PACA_AGUA',cantPedido:cant,cantEntrega:previas,precio:2300,subtotal:2300*cant}}}})
  }
  const p=await pedido(8,5)
  await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:adminId,fecha:registro,datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:anterior.toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:5}]}})}})
  const a=await pedido(2),b=await pedido(2)
  const capacidad=async(n:number)=>{
    const lectura=(await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)!
    expect(lectura.disponibles?.PACA_AGUA).toBe(n)
    expect((await calcularDisponibilidadFisicaPrisma(db,e.id)).disponible.PACA_AGUA).toBe(n)
  }
  const asignar=(id:string)=>PUT(new NextRequest('http://localhost/api/embarques/'+e.id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({pedidoIds:[id]})}),{params:Promise.resolve({id:e.id})})
  await capacidad(2)
  // Con otro hecho de origen desconocido dentro de la misión no se
  // puede demostrar que las cinco anteriores son todo lo ya entregado.
  const incierto=await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:adminId,fecha:new Date(+hoy+2000),datos:JSON.stringify({accion:'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:new Date(+hoy+1000).toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:1}]}})}})
  await db.pedido.update({where:{id:p.id},data:{cPacaAguaEnt:6}})
  await db.pedidoItem.updateMany({where:{pedidoId:p.id},data:{cantEntrega:6}})
  expect((await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)).toMatchObject({verificacion:'NO_VERIFICADA',disponibles:null,motivosNoVerificacion:expect.arrayContaining(['ENTREGA_SIN_EVIDENCIA'])})
  await expect(calcularDisponibilidadFisicaPrisma(db,e.id)).rejects.toThrow(/ENTREGA_MISION_SIN_EVIDENCIA/)
  expect((await asignar(a.id)).status).toBe(409)
  // Desmontaje únicamente del contraejemplo sintético.
  await db.historial.delete({where:{id:incierto.id}})
  await db.pedido.update({where:{id:p.id},data:{cPacaAguaEnt:5}})
  await db.pedidoItem.updateMany({where:{pedidoId:p.id},data:{cantEntrega:5}})
  await capacidad(2)
  const resultados=await Promise.all([asignar(a.id),asignar(b.id)])
  expect(resultados.map(r=>r.status).sort()).toEqual([200,409])
  await capacidad(0)
  const ganador=resultados[0].status===200?a:b,pendiente=ganador.id===a.id?b:a
  expect((await asignar(ganador.id)).status).toBe(200)
  await capacidad(0)
  const config=await db.config.findUnique({where:{clave:'stock_estimado_hoy'}})
  try {
   await setStockEstimadoHoy(100000,100000,0)
   const offlineId=randomUUID(),recarga=()=>new RegistrarRecargaEmbarqueUseCase().execute({embarqueId:e.id,offlineId,actorId:adminId,maxUnidades:7,carga:{...emptyStock(),PACA_AGUA:2}})
   await recarga();await expect(recarga()).resolves.toMatchObject({deduped:true})
   expect(await db.embarqueMovimiento.count({where:{embarqueId:e.id,tipo:'RECARGA'}})).toBe(1)
   await capacidad(2)
   expect((await asignar(pendiente.id)).status).toBe(200)
   await capacidad(0)
  } finally {
   await db.config.deleteMany({where:{clave:'stock_estimado_hoy'}})
   if(config)await db.config.create({data:config})
  }
 })
 async function contradiccion() {
  mockAuth.mockResolvedValue({user:{id:adminId,role:'ADMIN'},expires:'2099-01-01T00:00:00.000Z'})
  const t=await db.trabajador.create({data:{nombre:'QA contradiccion '+randomUUID(),rol:'REPARTIDOR',usaMoto:true,capacidadKg:1000}})
  const e=await db.embarque.create({data:{trabajadorId:t.id,createdById:adminId,fecha:new Date(),createdAt:creada,estado:'EN_RUTA',pacasAgua:80}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id,createdAt:creada,productos:{create:[{producto:'PACA_AGUA',cantidad:80}]}}})
  await db.embarqueProducto.create({data:{embarqueId:e.id,producto:'PACA_AGUA',cargadas:80}})
  await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto:'PACA_AGUA',cantidad:80,origen:'ALMACEN',destino:'VEHICULO',createdAt:creada}})
  const cli=await db.cliente.create({data:{nombre:'QA contradiccion '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
  const p=await db.pedido.create({data:{clienteId:cli.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',total:2300*85,totalPagado:0,saldo:2300*85,fecha:anterior,createdAt:new Date(+anterior-3600000),entregadoAt:new Date(+creada+1000),cPacaAguaPed:85,cPacaAguaEnt:9,items:{create:{producto:'PACA_AGUA',cantPedido:85,cantEntrega:9,precio:2300,subtotal:2300*85}}}})
  for(const [cantidad,fecha,origen] of [[3,anterior,undefined],[2,new Date(+anterior+2000),'antigua'],[4,new Date(+creada+1000),e.id]] as const) {
   await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:adminId,fecha:new Date(+fecha+1000),datos:JSON.stringify({accion:origen?'ENTREGA':'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:fecha.toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,...(origen?{embarqueSalidaId:origen}:{}),cantidades:[{producto:'PACA_AGUA',cantidad}]}})}})
  }
  const snapshot=await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:ACCION_ACUMULADO_SALIDA,usuarioId:adminId,fecha:new Date(+anterior+5000),datos:JSON.stringify({embarqueId:'antigua',acumulado:{...ceroEntregado(),cPacaAguaEnt:6}})}})
  const q=await db.pedido.create({data:{clienteId:cli.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'PENDIENTE',estadoEntrega:'PENDIENTE',estadoPago:'PENDIENTE',total:2300,totalPagado:0,saldo:2300,fecha:new Date(),cPacaAguaPed:1,items:{create:{producto:'PACA_AGUA',cantPedido:1,precio:2300,subtotal:2300}}}})
  expect((await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)).toMatchObject({verificacion:'NO_VERIFICADA',disponibles:null,motivosNoVerificacion:expect.arrayContaining(['ENTREGA_SIN_EVIDENCIA'])})
  return {e,p,q,snapshot}
 }
 it('B1: 80 cargadas y 76 pendientes; snapshot contradictorio no concede una unidad falsa',async()=>{
  const {e,q,snapshot}=await contradiccion()
  const old=await db.config.findUnique({where:{clave:'MAX_UNIDADES_EMBARQUE'}})
  try{
   await db.config.upsert({where:{clave:'MAX_UNIDADES_EMBARQUE'},create:{clave:'MAX_UNIDADES_EMBARQUE',valor:'100'},update:{valor:'100'}})
   const asignar=()=>PUT(new NextRequest('http://localhost/api/embarques/'+e.id,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({pedidoIds:[q.id]})}),{params:Promise.resolve({id:e.id})})
   const r=await asignar()
   expect(r.status,await r.text()).toBe(409)
   expect((await db.pedido.findUniqueOrThrow({where:{id:q.id}})).embarqueId).toBeNull()
   // Reparación de evidencia sintética (no cambiar mercancía real): el
   // snapshot ahora coincide con los cinco hechos anteriores acreditados.
   await db.historial.update({where:{id:snapshot.id},data:{datos:JSON.stringify({embarqueId:'antigua',acumulado:{...ceroEntregado(),cPacaAguaEnt:5}})}})
   expect((await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)?.disponibles?.PACA_AGUA).toBe(0)
   expect((await asignar()).status).toBe(409)
  }finally{
   await db.config.deleteMany({where:{clave:'MAX_UNIDADES_EMBARQUE'}})
   if(old)await db.config.create({data:old})
  }
 })
 it('B1: recarga nueva y cierre no consumen un snapshot contradictorio; nada se persiste',async()=>{
  const {e,p,snapshot}=await contradiccion()
  const config=await db.config.findUnique({where:{clave:'stock_estimado_hoy'}})
  try{
   await setStockEstimadoHoy(100000,100000,0)
   const offlineId=randomUUID()
   const recargar=()=>new RegistrarRecargaEmbarqueUseCase().execute({embarqueId:e.id,offlineId,actorId:adminId,maxUnidades:100,carga:{...emptyStock(),PACA_AGUA:1}})
   await expect(recargar()).rejects.toMatchObject({code:'CARGA_NO_VERIFICADA'})
   const recibido=await getRecibido(new NextRequest('http://localhost/api/embarques/'+e.id+'/cerrar/recibido'),{params:Promise.resolve({id:e.id})})
   expect(recibido.status,await recibido.text()).toBe(409)
   expect(mapCierreError('ENTREGA_MISION_SIN_EVIDENCIA: Revisa historial')?.status).toBe(409)
   expect(await db.embarqueMovimiento.count({where:{embarqueId:e.id,tipo:'RECARGA'}})).toBe(0)
   const cerrar=()=>new CerrarEmbarqueUseCase(new PrismaEmbarqueRepository(),new PrismaGastoEmbarqueRepository(),new PrismaEmbarqueProductoRepository(),new PrismaTransactionManager(),adminId,'ADMIN')
   const input={id:e.id,offlineId:randomUUID(),pedidos:[{pedidoId:p.id,entregado:'COMPLETO' as const,pagos:[],productosEntregados:{...ceroEntregado(),cPacaAguaEnt:76}}],productosRetorno:[{producto:'PACA_AGUA',devueltas:0,cambios:0,rotas:0}],dineroEntregado:0}
   await expect(cerrar().execute({...input,dryRun:true})).rejects.toThrow(/ENTREGA_MISION_SIN_EVIDENCIA/)
   await expect(cerrar().execute(input)).rejects.toThrow(/ENTREGA_MISION_SIN_EVIDENCIA/)
   expect((await db.embarque.findUniqueOrThrow({where:{id:e.id}})).estado).toBe('EN_RUTA')
   expect((await db.pedido.findUniqueOrThrow({where:{id:p.id}})).cPacaAguaEnt).toBe(9)
   expect(await db.pago.count({where:{pedidoId:p.id}})).toBe(0)
   // Confirmada la evidencia, la recarga física válida vuelve a operar.
   const datos=(n:number)=>JSON.stringify({embarqueId:'antigua',acumulado:{...ceroEntregado(),cPacaAguaEnt:n}})
   await db.historial.update({where:{id:snapshot.id},data:{datos:datos(5)}})
   await expect(recargar()).resolves.toMatchObject({deduped:false})
   // Un replay de la misma operación YA aplicada no incrementa custodia
   // aunque luego aparezca una nueva evidencia contradictoria.
   await db.historial.update({where:{id:snapshot.id},data:{datos:datos(6)}})
   await expect(recargar()).resolves.toMatchObject({deduped:true})
   expect(await db.embarqueMovimiento.count({where:{embarqueId:e.id,tipo:'RECARGA'}})).toBe(1)
  }finally{
   await db.config.deleteMany({where:{clave:'stock_estimado_hoy'}})
   if(config)await db.config.create({data:config})
  }
 })

 it('M1: BOTELLON de campos Fab/Dom legados, tres previos y dos propios: stock y cierre suman la misma cantidad física',async()=>{
  const t=await db.trabajador.create({data:{nombre:'QA botellon '+randomUUID(),rol:'REPARTIDOR',usaMoto:true,capacidadKg:1000}})
  const e=await db.embarque.create({data:{trabajadorId:t.id,createdById:adminId,fecha:new Date(),createdAt:creada,estado:'EN_RUTA'}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id,createdAt:creada,productos:{create:[{producto:'BOTELLON',cantidad:10}]}}})
  await db.embarqueProducto.create({data:{embarqueId:e.id,producto:'BOTELLON',cargadas:10}})
  await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto:'BOTELLON',cantidad:10,origen:'ALMACEN',destino:'VEHICULO',createdAt:creada}})
  const cliente=await db.cliente.create({data:{nombre:'QA botellon '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
  const p=await db.pedido.create({data:{clienteId:cliente.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',total:7000*7,totalPagado:0,saldo:7000*7,fecha:anterior,createdAt:new Date(+anterior-3600000),entregadoAt:new Date(+creada+1000),cBotellonFabPed:3,cBotellonDomPed:4,cBotellonFabEnt:3,cBotellonDomEnt:2,items:{create:{producto:'BOTELLON',cantPedido:7,cantEntrega:5,precio:7000,subtotal:7000*7}}},include:{items:true,factura:{select:{id:true}}}})
  for(const [cantidad,fecha,origen] of [[3,anterior,undefined],[2,new Date(+creada+1000),e.id]] as const){
   await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:adminId,fecha:new Date(+fecha+1000),datos:JSON.stringify({accion:origen?'ENTREGA':'ENTREGA_OFICINA',consultaEntrega:{version:1,fecha:fecha.toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,...(origen?{embarqueSalidaId:origen}:{}),cantidades:[{producto:'BOTELLON',cantidad}]}})}})
  }
  const lectura=(await leerResumenFisicoEmbarques(db,[e.id])).get(e.id)!
  const escritor=await calcularDisponibilidadFisicaPrisma(db,e.id)
  const cierre=await new SalidasMisionService().entregadasLegadas(db,e.id,[p],[],[],false)
  expect(lectura).toMatchObject({verificacion:'VERIFICADA',custodia:{BOTELLON:8},disponibles:{BOTELLON:6},comprometidas:{BOTELLON:2}})
  expect(escritor.custodia.BOTELLON).toBe(8)
  expect(escritor.disponible.BOTELLON).toBe(6)
  expect(cierre.BOTELLON).toBe(2)
 })

})
