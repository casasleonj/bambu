import { afterAll,beforeEach,describe,expect,it,vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { testPrisma as db,resetAndSeed,disconnect,getAdminUser,registrarBaseDia } from './setup'
import { todayInBogota,startOfDayInBogota,dayInBogota } from '@/lib/date-helpers'
import { conConteosReporte } from './conteos-reporte-fixture'
import { FLAG_ENTREGA_VIVA } from '@/lib/entrega-fisica-viva'
const actor={id:'placeholder',role:'ADMIN'}
vi.mock('@/lib/auth-check',()=>({requireAuth:vi.fn(async()=>({user:actor})),requireRole:vi.fn(async()=>({user:actor}))}))
vi.mock('next/cache',()=>({unstable_cache:(fn:unknown)=>fn,revalidateTag:vi.fn()}))
vi.mock('@/lib/realtime',()=>({publishRealtimeEvent:vi.fn(async()=>{})}))
vi.mock('@/lib/notifications/notify-event',()=>({notifyEvent:vi.fn(async()=>{})}))
vi.mock('@/lib/push',()=>({sendPushToUser:vi.fn(async()=>{})}))
import { GET,POST } from '@/app/api/cierre/route'
import { GET as casosGET } from '@/app/api/responsabilidades/route'
import { POST as resolverCaso } from '@/app/api/responsabilidades/[id]/resolver/route'
import { ACCION_CASO_INVENTARIO_CIERRE } from '@/lib/casos-inventario'
import type { InventarioUbicaciones } from '@/lib/cierre-inventario-ubicaciones'
import { construirResumenCierre } from '@/lib/cierre-resumen'
import { resolverStockInicial } from '@/lib/stock-inicial'
import { resolverInventarioAGuardar, JustificacionInventarioError } from '@/lib/inventario-cierre-guardar'

let fecha:string,inicio:Date,selladorId:string
const fechaMs=(n:number)=>new Date(+inicio+n)
const leer=async(dia=fecha)=>{
 const res=await GET(new NextRequest('http://localhost/api/cierre?fecha='+dia))
 expect(res.status,JSON.stringify(await res.clone().json())).toBe(200)
 return await res.json() as {status:string;embarquesPendientes:{id:string}[];cierre:{inventarioUbicaciones?:InventarioUbicaciones;produccion?:{stockFinAgua:number;stockIniAgua:number};stockInicialSugerido?:{stockIniAgua:number};aguaVendida:number}}
}
const post=(stockFinAgua=132,justificacionInventario?:string,stockIniAgua=142)=>POST(new NextRequest('http://localhost/api/cierre',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(conConteosReporte({
 fecha,baseDia:50000,salarios:0,stockIniAgua,prodAgua:0,stockFinAgua,justificacionInventario,stockIniHielo:0,prodHielo:0,stockFinHielo:0,stockInicialEsperado:{stockIniAgua,stockIniHielo:0,stockIniBotellon:0},sinProduccion:false,reporte:JSON.stringify({arqueo:{50000:1}})
}))}))
const crearMision=async(agua:number,cuando:Date,estado:'ABIERTO'|'EN_RUTA'='EN_RUTA',hielo=0)=>{
 const t=await db.trabajador.create({data:{nombre:'QA ubicacion '+randomUUID(),rol:'REPARTIDOR',usaMoto:true,capacidadKg:500}})
 const productos=[{producto:'PACA_AGUA',cantidad:agua},{producto:'PACA_HIELO',cantidad:hielo}].filter(p=>p.cantidad>0) as {producto:'PACA_AGUA'|'PACA_HIELO';cantidad:number}[]
 const e=await db.embarque.create({data:{trabajadorId:t.id,createdById:actor.id,fecha:cuando,createdAt:cuando,estado,pacasAgua:agua,pacasHielo:hielo,
   ...(estado==='EN_RUTA'?{despachadoAt:cuando,jornadaDespacho:new Date(dayInBogota(cuando)),numeroViajeDia:1}:{}),
   productos:{create:productos.map(p=>({producto:p.producto,cargadas:p.cantidad}))}}})
 const c=await db.embarqueCarga.create({data:{embarqueId:e.id,createdAt:cuando,productos:{create:productos}}})
 await db.embarqueMovimiento.createMany({data:productos.map(p=>({embarqueId:e.id,cargaId:c.id,tipo:'CARGA',producto:p.producto,cantidad:p.cantidad,destino:'VEHICULO',createdAt:cuando}))})
 return e
}
const producir=async(dia:Date,conteo:number,cuando:Date,hielo=0)=>{
 return db.produccion.create({data:{fecha:dia,turno:'MANANA',trabajadorId:selladorId,comSellTotal:0,createdAt:cuando,items:{create:[
  {producto:'PACA_AGUA',conteoA:0,conteoB:0,producido:0,stockIni:142,comSellador:0,stockFinFisico:conteo,conteoFinalAt:cuando},
  {producto:'PACA_HIELO',conteoA:0,conteoB:0,producido:0,stockIni:0,comSellador:0,stockFinFisico:hielo,conteoFinalAt:cuando},
 ]}}})
}
describe('#1029 GET inventario localizado sin reescribir cierre',()=>{
 beforeEach(async()=>{
  await resetAndSeed();actor.id=(await getAdminUser()).id;fecha=todayInBogota();inicio=startOfDayInBogota(fecha)
  vi.stubEnv(FLAG_ENTREGA_VIVA,'')
  await db.cierreDia.deleteMany({})
  for(const [clave,valor] of [['STOCK_INI_AGUA','142'],['STOCK_INI_HIELO','0'],['STOCK_INI_BOTELLON','0']])
   await db.config.upsert({where:{clave},update:{valor},create:{clave,valor}})
  selladorId=(await db.trabajador.create({data:{nombre:'QA sellador '+randomUUID(),rol:'SELLADOR',tipoPago:'COMISION'}})).id
  await registrarBaseDia(fecha,50000)
 })
 afterAll(async()=>{vi.unstubAllEnvs();await disconnect()})
 it('ruta 80/fábrica62, parcial, recarga, retorno, cierre bloqueado y snapshot intacto',async()=>{
  const e=await crearMision(80,fechaMs(6))
  const produccion=await producir(inicio,62,fechaMs(10))
  // La foto del registro de producción puede ser vieja (#740); la jornada usa el ancla vigente.
  await db.produccionItem.updateMany({where:{produccionId:produccion.id,producto:'PACA_AGUA'},data:{stockIni:150}})
  const a=await leer()
  expect(a.cierre.produccion?.stockIniAgua).toBe(150)
  expect(a.cierre.stockInicialSugerido).toEqual(await resolverStockInicial(db,inicio))
  expect(a.cierre.stockInicialSugerido?.stockIniAgua).toBe(142)
  expect(a.status).toBe('INCOMPLETO')
  expect(a.cierre.produccion?.stockFinAgua).toBe(62)
  expect(a.cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({esperado:142,fabrica:62,enRuta:80,cargadasSinSalir:0,localizado:142,diferencia:0,motivos:[]})
  expect(await db.cierreDia.count()).toBe(0)
  expect((await post()).status).toBe(400)
  const prep=await crearMision(5,fechaMs(12),'ABIERTO')
  const preparada=await leer()
  expect(preparada.cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({esperado:142,fabrica:57,enRuta:80,cargadasSinSalir:5,localizado:142,diferencia:0,
    detalle:expect.arrayContaining([expect.objectContaining({embarqueId:prep.id,estado:'ABIERTO',viaje:null,unidades:5})])})
  // El espejo contradictorio rompe la certeza, sin presentar cero ni faltante.
  await db.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:prep.id,producto:'PACA_AGUA'}},data:{cargadas:6}})
  expect((await leer()).cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({cargadasSinSalir:null,diferencia:null,motivos:expect.arrayContaining(['CUSTODIA_SIN_EVIDENCIA'])})
  await db.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:prep.id,producto:'PACA_AGUA'}},data:{cargadas:5}})
  await db.embarque.update({where:{id:prep.id},data:{estado:'CANCELADO'}})
  const cliente=await db.cliente.create({data:{nombre:'QA parcial '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
  const p=await db.pedido.create({data:{clienteId:cliente.id,embarqueId:e.id,canal:'DOMICILIO',origen:'PEDIDO',fecha:fechaMs(7),createdAt:fechaMs(7),entregadoAt:fechaMs(20),estado:'ENTREGADO',estadoEntrega:'ENTREGADO',estadoPago:'PENDIENTE',total:23000,saldo:23000,totalPagado:0,cPacaAguaPed:10,cPacaAguaEnt:10,
    items:{create:{producto:'PACA_AGUA',cantPedido:10,cantEntrega:10,precio:2300,subtotal:23000}}}})
  await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:actor.id,fecha:fechaMs(21),datos:JSON.stringify({accion:'ENTREGA',parcial:false,consultaEntrega:{version:1,fecha:fechaMs(20).toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,embarqueSalidaId:e.id,cantidades:[{producto:'PACA_AGUA',cantidad:10}]}})}})
  const b=await leer()
  expect(b.cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({esperado:132,fabrica:62,enRuta:70,localizado:132,diferencia:0})
  // Recarga registrada físicamente: ya no está en fábrica, no es una venta.
  const r=await db.embarqueCarga.create({data:{embarqueId:e.id,createdAt:fechaMs(25),productos:{create:[{producto:'PACA_AGUA',cantidad:5}]}}})
  await db.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:e.id,producto:'PACA_AGUA'}},data:{cargadas:85}})
  await db.embarque.update({where:{id:e.id},data:{pacasAgua:85}})
  await db.embarqueMovimiento.create({data:{embarqueId:e.id,cargaId:r.id,tipo:'RECARGA',producto:'PACA_AGUA',cantidad:5,origen:'ALMACEN',destino:'VEHICULO',createdAt:fechaMs(25)}})
  const c=await leer()
  expect(c.cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({esperado:132,fabrica:57,enRuta:75,localizado:132,diferencia:0})
  expect(c.cierre.aguaVendida).toBe(10)
  expect(await db.pago.count({where:{pedidoId:p.id}})).toBe(0)
  expect((await construirResumenCierre(db,fecha)).cierre).not.toHaveProperty('inventarioUbicaciones')
  await db.embarque.update({where:{id:e.id},data:{estado:'CERRADO',horaLlegada:fechaMs(40),devueltasAgua:75}})
  await db.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:e.id,producto:'PACA_AGUA'}},data:{devueltas:75}})
  const d=await leer();expect(d.status).toBe('COMPLETO');expect(d.cierre.produccion?.stockFinAgua).toBe(132)
  expect(d.cierre).not.toHaveProperty('inventarioUbicaciones')
  expect((await db.produccion.findUniqueOrThrow({where:{id:produccion.id},include:{items:true}})).items.find(i=>i.producto==='PACA_AGUA')?.stockFinFisico).toBe(62)
  const result=await post();expect(result.status,JSON.stringify(await result.clone().json())).toBe(201)
  const guardado=await db.cierreDia.findUniqueOrThrow({where:{fecha:inicio}})
  expect(guardado.stockFinAgua).toBe(132)
  expect(guardado.stockIniAgua).toBe(142)
  expect(guardado.reporte).not.toHaveProperty('inventarioUbicaciones')
  expect(await db.responsibilityCase.count({where:{tipo:'DISCREPANCIA_INVENTARIO'}})).toBe(0)
  await crearMision(5,fechaMs(50),'ABIERTO')
  expect((await leer()).status).toBe('CERRADO')
  expect((await leer()).cierre).not.toHaveProperty('inventarioUbicaciones')
  expect((await db.cierreDia.findUniqueOrThrow({where:{fecha:inicio}})).reporte).toEqual(guardado.reporte)
 })
 it('una preparación ABIERTO sin otro viaje en ruta impide el cierre mientras la carga sigue a bordo',async()=>{
  await crearMision(80,fechaMs(6),'ABIERTO')
  await producir(inicio,62,fechaMs(10))
  const r=await leer()
  expect(r.status).toBe('INCOMPLETO')
  expect(r.cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({esperado:142,fabrica:62,enRuta:0,cargadasSinSalir:80,localizado:142,diferencia:0})
  const bloqueo=await post(62,'Verificar carga')
  expect(bloqueo.status).toBe(400)
  expect((await bloqueo.json()).error.message).toBe('Hay embarques abiertos que deben cerrarse primero')
  expect(await db.cierreDia.count()).toBe(0)
  expect(await db.responsibilityCase.count({where:{tipo:'DISCREPANCIA_INVENTARIO'}})).toBe(0)
 })
 it('día histórico abierto no reutiliza saldo hoy; carga anterior que vuelve luego sigue incierta al corte',async()=>{
  const ayer=new Date(+inicio-86400000)
  const e=await crearMision(8,new Date(+ayer+10))
  await producir(ayer,134,new Date(+ayer+20))
  await db.embarque.update({where:{id:e.id},data:{estado:'CERRADO',horaLlegada:fechaMs(55),devueltasAgua:8}})
  await db.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:e.id,producto:'PACA_AGUA'}},data:{devueltas:8}})
  const r=await leer(dayInBogota(ayer))
  expect(r.cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({fabrica:134,enRuta:null,cargadasSinSalir:null,diferencia:null,motivos:expect.arrayContaining(['CORTE_HISTORICO'])})
 })
 it('arrastre anterior ya devuelto hoy: diferencia de cierre calculado no prueba faltante físico',async()=>{
  const ayer=new Date(+inicio-86400000)
  const e=await crearMision(8,new Date(+ayer+10))
  await db.embarque.update({where:{id:e.id},data:{estado:'CERRADO',horaLlegada:fechaMs(5),devueltasAgua:8}})
  await db.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:e.id,producto:'PACA_AGUA'}},data:{devueltas:8}})
  await producir(inicio,140,fechaMs(10))
  const r=await leer()
  expect(r.status).toBe('COMPLETO')
  const u=r.cierre.inventarioUbicaciones?.porProducto.PACA_AGUA
  expect(u).toMatchObject({fabrica:140,enRuta:0,cargadasSinSalir:0,localizado:140,diferencia:null,motivos:expect.arrayContaining(['ARRASTRE_ANTERIOR'])})
  expect(u!.esperado).not.toBe(140)
  // Es el mismo resolver puro del POST: justificación requerida por su cálculo regular,
  // aunque la reconstrucción histórica de ubicaciones no demuestre falta física.
  const {cierre}=await construirResumenCierre(db,fecha)
  const args={inventario:cierre.inventario,declarado:{PACA_AGUA:140,PACA_HIELO:0},esperado:{PACA_AGUA:u!.esperado,PACA_HIELO:0,BOTELLON:0},justificacion:null}
  expect(()=>resolverInventarioAGuardar(args)).toThrow(JustificacionInventarioError)
  expect(resolverInventarioAGuardar({...args,justificacion:'Revisar arrastre'}).marcados).toContainEqual({producto:'PACA_AGUA',diferencia:140-u!.esperado,negativoPor:0})
  expect(await db.cierreDia.count()).toBe(0)
  const resultado=await post(140,'Revisar arrastre',r.cierre.stockInicialSugerido!.stockIniAgua)
  expect(resultado.status,JSON.stringify(await resultado.clone().json())).toBe(201)
  const caso=await db.responsibilityCase.findFirstOrThrow({where:{tipo:'DISCREPANCIA_INVENTARIO'}})
  expect(caso.descripcion).toContain('No confirma un faltante físico')
  expect(caso.montoEstimado).toBeNull()
  const evidencia=await db.historial.findFirstOrThrow({where:{registroId:caso.id,accion:ACCION_CASO_INVENTARIO_CIERRE}})
  expect(JSON.parse(evidencia.datos)).toMatchObject({producto:'PACA_AGUA',diferencia:140-u!.esperado,diferenciaNoVerificada:true,motivosUbicacion:expect.arrayContaining(['ARRASTRE_ANTERIOR'])})
  const listado=await casosGET(new NextRequest('http://localhost/api/responsabilidades'))
  expect(listado.status).toBe(200)
  const datos=await listado.json()
  expect(datos.casos.find((c:{id:string})=>c.id===caso.id)).toMatchObject({etiqueta:'INVENTARIO_POR_VERIFICAR',puedeDescontar:false})
  expect(datos.resumen.find((x:{trabajadorId:string})=>x.trabajadorId===selladorId)).toMatchObject({faltantes:0,porVerificar:1})
  const guardado=await db.cierreDia.findUniqueOrThrow({where:{fecha:inicio}})
  expect(guardado.stockFinAgua).toBe(140)
  expect(guardado.reporte).toMatchObject({inventarioCalculadoV1:true,inventarioMarcado:{marcados:expect.arrayContaining([expect.objectContaining({producto:'PACA_AGUA',diferencia:140-u!.esperado})])}})
  expect(guardado.reporte).not.toHaveProperty('inventarioUbicaciones')
  const descuentosAntes=await db.descuentoRepartidor.count()
  const intentoCargo=await resolverCaso(new NextRequest('http://localhost/api/responsabilidades/'+caso.id+'/resolver',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({resolucion:'CON_CARGO',autorizadoPorId:actor.id,motivo:'Intento sintético'})}),{params:Promise.resolve({id:caso.id})})
  expect(intentoCargo.status).toBe(400)
  expect((await intentoCargo.json()).error.message).toBe('El descuento exige embarque asociado')
  expect(await db.descuentoRepartidor.count()).toBe(descuentosAntes)
  expect((await db.responsibilityCase.findUniqueOrThrow({where:{id:caso.id}})).estado).toBe('ABIERTA')
 })
 it('entrega directa explícita desde fábrica permite cuadre; una entrega oficina sin origen no lo certifica',async()=>{
  await crearMision(80,fechaMs(6))
  await producir(inicio,62,fechaMs(10))
  const cliente=await db.cliente.create({data:{nombre:'QA retiro '+randomUUID(),telefono:randomUUID(),direccion:'QA'}})
  const p=await db.pedido.create({data:{clienteId:cliente.id,canal:'DOMICILIO',origen:'PEDIDO',fecha:fechaMs(7),createdAt:fechaMs(7),entregadoAt:fechaMs(20),estado:'ENTREGADO',estadoEntrega:'ENTREGADO',estadoPago:'PENDIENTE',total:23000,saldo:23000,totalPagado:0,cPacaAguaPed:10,cPacaAguaEnt:10,items:{create:{producto:'PACA_AGUA',cantPedido:10,cantEntrega:10,precio:2300,subtotal:23000}}}})
  const datos={accion:'ENTREGA',parcial:false,consultaEntrega:{version:1,fecha:fechaMs(20).toISOString(),precisionFecha:'INSTANTE',eventoEntregaId:null,embarqueSalidaId:null,cantidades:[{producto:'PACA_AGUA',cantidad:10}]}}
  const h=await db.historial.create({data:{entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:actor.id,fecha:fechaMs(21),datos:JSON.stringify(datos)}})
  expect((await leer()).cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({esperado:132,fabrica:52,enRuta:80,localizado:132,diferencia:0,motivos:[]})
  const {embarqueSalidaId: _origen, ...sinOrigen}=datos.consultaEntrega
  await db.historial.update({where:{id:h.id},data:{datos:JSON.stringify({...datos,accion:'ENTREGA_OFICINA',consultaEntrega:sinOrigen})}})
  expect((await leer()).cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({diferencia:null,motivos:expect.arrayContaining(['ORIGEN_ENTREGA_INCIERTO'])})
  // #1409: la auditoría atómica acredita que no había embarque en ese registro,
  // sin convertir la asignación mutable en evidencia de retiro físico.
  await db.historial.update({where:{id:h.id},data:{datos:JSON.stringify({...datos,accion:'ENTREGA_OFICINA',saleDeEmbarqueId:null,consultaEntrega:sinOrigen})}})
  expect((await leer()).cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({esperado:132,fabrica:52,enRuta:80,localizado:132,diferencia:0,motivos:[],entregasPorGestion:{pedidos:10,embarques:0,sinIndicar:0}})
  await db.historial.update({where:{id:h.id},data:{datos:JSON.stringify({...datos,accion:'ENTREGA_OFICINA',saleDeEmbarqueId:'mision-anterior',consultaEntrega:sinOrigen})}})
  expect((await leer()).cierre.inventarioUbicaciones?.porProducto.PACA_AGUA).toMatchObject({diferencia:null,motivos:expect.arrayContaining(['ORIGEN_ENTREGA_INCIERTO'])})
  // Los únicos roles que consultan Caja: no se amplió acceso al DTO.
  try {
   actor.role='CONTADOR';expect((await leer()).cierre.inventarioUbicaciones).toBeDefined()
   actor.role='ASISTENTE';expect((await leer()).cierre.inventarioUbicaciones).toBeDefined()
   for(const role of ['REPARTIDOR','SELLADOR']){actor.role=role;expect((await GET(new NextRequest('http://localhost/api/cierre?fecha='+fecha))).status).toBe(403)}
  } finally {actor.role='ADMIN'}
 })

})
