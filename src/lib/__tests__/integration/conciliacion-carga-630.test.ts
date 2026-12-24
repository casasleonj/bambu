import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { dateRangeForDay, todayInBogota } from '@/lib/date-helpers'
import { cargasPorConciliar, conciliarCargaAdmin } from '@/lib/conciliar-carga-admin'
import { movimientoFabrica } from '@/lib/salidas-fabrica'
import { deltaDesdeFoto } from '@/lib/foto-bodega'
import { correccionesPreviasAlConteo, ENTIDAD_CONCILIACION_CARGA } from '@/lib/conciliacion-carga'
import { calcularDisponibilidadFisicaPrisma } from '@/modules/embarques/domain/services/disponibilidad-fisica.service'
import { verificarEspejoCarga } from '@/modules/embarques/domain/services/carga-bodega.service'
import { calcularInventarioCierre } from '@/lib/inventario-cierre'
import { construirResumenCierre } from '@/lib/cierre-resumen'
import { leerFotoBodega } from '@/lib/produccion-bodega'
const actor={id:'placeholder',role:'ADMIN'}
vi.mock('@/lib/auth-check',()=>({requireAuth:vi.fn(async()=>({user:actor})),requireRole:vi.fn(async()=>({user:actor}))}))
import { GET as leerProduccion } from '@/app/api/produccion/route'

describe('#630 conciliación documental',()=>{
  let admin:string, repartidor:string
  const fecha=todayInBogota(), inicio=dateRangeForDay(fecha).gte, fin=dateRangeForDay(fecha).lt
  const h=(ms:number)=>new Date(+inicio+ms)
  let n=0
  beforeAll(async()=>{
    await resetAndSeed()
    admin=(await getAdminUser()).id;actor.id=admin
    repartidor=(await testPrisma.trabajador.create({data:{nombre:'Repartidor QA conciliación',rol:'REPARTIDOR',tipoPago:'COMISION'}})).id
  })
  afterAll(disconnect)
  const embarque=async(carga=5,espejo=7,estado:'CERRADO'|'ABIERTO'='CERRADO',retorno=0)=>testPrisma.embarque.create({data:{
    trabajadorId:repartidor,fecha:inicio,numeroDia:++n,estado,pacasAgua:espejo,devueltasAgua:retorno,
    horaLlegada:estado==='CERRADO'?h(30):null,
    productos:{create:{producto:'PACA_AGUA',cargadas:espejo,devueltas:retorno}},
    cargas:{create:{createdAt:h(10),productos:{create:{producto:'PACA_AGUA',cantidad:carga}}}},
  },include:{cargas:true,productos:true}})
  const entrada=async(e:Awaited<ReturnType<typeof embarque>>,eleccion:'HISTORIAL'|'REGISTRO')=>{
    const p=(await cargasPorConciliar(testPrisma,fecha)).find(c=>c.embarqueId===e.id&&c.producto==='PACA_AGUA')!
    return {embarqueId:e.id,producto:'PACA_AGUA' as const,eleccion,...(eleccion==='REGISTRO'?{cargaId:e.cargas[0].id}:{}),evidencia:'Documento QA acredita la cantidad física.',huella:p.huella,referencia:randomUUID()}
  }
  it('registro confirmado modifica el hecho proyectado en el instante original, nunca el conteo ya realizado',async()=>{
    const e=await embarque()
    try {
      const i=await entrada(e,'REGISTRO')
      const antes=await movimientoFabrica(testPrisma,{desde:inicio,hasta:fin})
      expect(antes.inciertos).toContain('PACA_AGUA')
      const [a,b]=await Promise.all([testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,admin,i),{timeout:15000}),testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,admin,i),{timeout:15000})])
      expect([a.deduped,b.deduped].sort()).toEqual([false,true])
      const despues=await movimientoFabrica(testPrisma,{desde:inicio,hasta:fin})
      expect(despues.inciertos).toBeUndefined()
      expect(despues.salidas.PACA_AGUA-antes.salidas.PACA_AGUA).toBe(2)
      const foto={version:1 as const,corte:h(20).toISOString(),salidas:antes.salidas.PACA_AGUA,entradas:0,ajustes:0}
      expect(deltaDesdeFoto(foto,{salidas:despues.salidas.PACA_AGUA,entradas:0},correccionesPreviasAlConteo(despues.correccionesCarga,'PACA_AGUA',foto.corte))).toEqual({salidas:0,entradas:0})
      const posterior=await movimientoFabrica(testPrisma,{desde:h(20),hasta:fin})
      expect(posterior.salidas.PACA_AGUA).toBe(0)
      expect(await testPrisma.historial.count({where:{entidad:ENTIDAD_CONCILIACION_CARGA,registroId:e.id}})).toBe(1)
      expect((await testPrisma.embarqueCargaProducto.findFirstOrThrow({where:{cargaId:e.cargas[0].id}})).cantidad).toBe(5)
      expect((await calcularDisponibilidadFisicaPrisma(testPrisma,e.id)).custodia.PACA_AGUA).toBe(7)
    }finally{await testPrisma.embarque.delete({where:{id:e.id}})}
  })
  it('no permite una cifra inferior al retorno probado ni una huella vencida',async()=>{
    const e=await embarque(5,7,'CERRADO',6)
    try{
      const i=await entrada(e,'HISTORIAL')
      await expect(testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,admin,i))).rejects.toMatchObject({status:409})
      await expect(testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,admin,{...i,huella:'0'.repeat(64)}))).rejects.toMatchObject({status:409})
      expect(await testPrisma.historial.count({where:{entidad:ENTIDAD_CONCILIACION_CARGA,registroId:e.id}})).toBe(0)
    }finally{await testPrisma.embarque.delete({where:{id:e.id}})}
  })
  it('un cierre de caja anterior permanece idéntico y no se simula otro movimiento de hoy',async()=>{
    const anterior=new Date(+inicio-86_400_000)
    const cierre=await testPrisma.cierreDia.create({data:{fecha:anterior,createdAt:new Date(+anterior+60),stockFinAgua:100,reporte:{inventarioCalculadoV1:true,observacion:'Corte histórico inmutable'}}})
    const e=await embarque(5,7,'CERRADO',5)
    try{
      await testPrisma.embarqueCarga.updateMany({where:{embarqueId:e.id},data:{createdAt:new Date(+anterior+10)}})
      const i=await entrada(e,'HISTORIAL')
      const antes=await movimientoFabrica(testPrisma,{desde:inicio,hasta:fin})
      expect(antes.inciertos).toContain('PACA_AGUA')
      await testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,admin,i))
      const despues=await movimientoFabrica(testPrisma,{desde:inicio,hasta:fin})
      expect(despues.inciertos).toBeUndefined()
      expect(despues.salidas.PACA_AGUA).toBe(0)
      expect(despues.entradas.PACA_AGUA).toBe(5)
      expect(await testPrisma.cierreDia.findUniqueOrThrow({where:{id:cierre.id}})).toEqual(cierre)
    }finally{
      await testPrisma.embarque.delete({where:{id:e.id}})
      await testPrisma.cierreDia.delete({where:{id:cierre.id}})
    }
  })
  it('una aceptación de espejo histórico no se hereda por coincidir las sumas, pero ignora una carga nueva de otro producto',async()=>{
    const e=await embarque(5,7,'CERRADO',5)
    try{
      const i=await entrada(e,'HISTORIAL')
      await testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,admin,i))
      expect((await cargasPorConciliar(testPrisma,fecha)).some(c=>c.embarqueId===e.id)).toBe(false)
      // Un nuevo hecho de hielo no altera la evidencia de agua.
      await testPrisma.embarqueCarga.create({data:{embarqueId:e.id,createdAt:h(12),productos:{create:{producto:'PACA_HIELO',cantidad:2}}}})
      await testPrisma.embarqueProducto.create({data:{embarqueId:e.id,producto:'PACA_HIELO',cargadas:2}})
      expect((await cargasPorConciliar(testPrisma,fecha)).some(c=>c.embarqueId===e.id)).toBe(false)
      // Distintas cargas de agua 4+1 conservan total 5 vs espejo 7.
      await testPrisma.embarqueCargaProducto.update({where:{cargaId_producto:{cargaId:e.cargas[0].id,producto:'PACA_AGUA'}},data:{cantidad:4}})
      await testPrisma.embarqueCarga.create({data:{embarqueId:e.id,createdAt:h(13),productos:{create:{producto:'PACA_AGUA',cantidad:1}}}})
      const revisada=(await cargasPorConciliar(testPrisma,fecha)).find(c=>c.embarqueId===e.id&&c.producto==='PACA_AGUA')
      expect(revisada).toMatchObject({historial:5,espejo:7})
      expect(revisada?.huella).not.toBe(i.huella)
      expect((await movimientoFabrica(testPrisma,{desde:inicio,hasta:fin})).inciertos).toContain('PACA_AGUA')
      await testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,admin,{...i,huella:revisada!.huella,referencia:randomUUID(),evidencia:'Nuevo documento acredita las dos cargas de agua 4+1.'}))
      expect((await cargasPorConciliar(testPrisma,fecha)).some(c=>c.embarqueId===e.id)).toBe(false)
      // Una ampliación coherente no requiere repetir la aceptación anterior.
      await testPrisma.embarqueCarga.create({data:{embarqueId:e.id,createdAt:h(14),productos:{create:{producto:'PACA_AGUA',cantidad:2}}}})
      expect((await cargasPorConciliar(testPrisma,fecha)).some(c=>c.embarqueId===e.id)).toBe(false)
      expect(await testPrisma.historial.count({where:{entidad:ENTIDAD_CONCILIACION_CARGA,registroId:e.id}})).toBe(2)
    }finally{await testPrisma.embarque.delete({where:{id:e.id}})}
  })
  it('turnos previos: corrige la diferencia derivada, no los conteos/snapshots; una foto con el ID incluido no resta otra vez',async()=>{
    const e=await embarque(5,5,'CERRADO',0)
    const sellador=(await testPrisma.trabajador.create({data:{nombre:'Sellador QA evidencia',rol:'SELLADOR',tipoPago:'COMISION'}})).id
    let primero='',segundo='',cierreHistorico=''
    try{
      const p1=(await leerFotoBodega(testPrisma,inicio,h(20))).porProducto('PACA_AGUA')
      expect(p1.salidas).toBe(5)
      expect(p1.correccionesCarga).toEqual([])
      const prod1=await testPrisma.produccion.create({data:{fecha:inicio,createdAt:h(20),turno:'MANANA',trabajadorId:sellador,comSellTotal:0,items:{create:{
        producto:'PACA_AGUA',stockIni:100,stockFinFisico:93,stockFinEsperado:95,conteoFinalAt:h(20),fotoBodega:{...p1},diferencia:2,comSellador:0
      }}},include:{items:true}})
      primero=prod1.id
      // Una edición antigua del espejo dejó la divergencia tras el conteo.
      await testPrisma.embarqueProducto.update({where:{embarqueId_producto:{embarqueId:e.id,producto:'PACA_AGUA'}},data:{cargadas:7}})
      await testPrisma.embarque.update({where:{id:e.id},data:{pacasAgua:7}})
      const i=await entrada(e,'REGISTRO')
      await testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,admin,i))
      const p2=(await leerFotoBodega(testPrisma,inicio,h(40))).porProducto('PACA_AGUA')
      expect(p2.salidas).toBe(7)
      expect(p2.correccionesCarga).toEqual(['conciliacion-carga:'+i.referencia])
      const prod2=await testPrisma.produccion.create({data:{fecha:inicio,createdAt:h(40),turno:'TARDE',trabajadorId:sellador,comSellTotal:0,items:{create:{
        producto:'PACA_AGUA',stockIni:100,stockFinFisico:93,stockFinEsperado:93,conteoFinalAt:h(40),fotoBodega:{...p2},diferencia:0,comSellador:0
      }}},include:{items:true}})
      segundo=prod2.id
      const inv=(await calcularInventarioCierre(testPrisma,[prod1,prod2],fin)).PACA_AGUA!
      expect(inv.valor).toBe(93)
      expect(inv.conteosDelDia).toMatchObject([
        {diferenciaAcumulada:0,diferenciaPropia:0,diferenciaRegistrada:2},
        {diferenciaAcumulada:0,diferenciaPropia:0},
      ])
      const ambos=await testPrisma.produccion.findMany({where:{id:{in:[primero,segundo]}},include:{items:true},orderBy:{createdAt:'asc'}})
      expect(ambos).toEqual([prod1,prod2])
      const respuesta=await leerProduccion(new NextRequest(`http://localhost/api/produccion?fecha=${fecha}`))
      expect(respuesta.status).toBe(200)
      const historial=(await respuesta.json()).produccion
      expect(historial.find((r:{id:string})=>r.id===primero).items[0]).toMatchObject({diferencia:2,diferenciaRevision:{diferencia:0,corregida:true}})
      expect(historial.find((r:{id:string})=>r.id===segundo).items[0].diferenciaRevision).toBeUndefined()
      const cierre=await testPrisma.cierreDia.create({data:{fecha:inicio,stockFinAgua:93,reporte:{inventarioCalculadoV1:true}}})
      cierreHistorico=cierre.id
      const cerrado=await leerProduccion(new NextRequest(`http://localhost/api/produccion?fecha=${fecha}`))
      expect(cerrado.status).toBe(200)
      const congelado=(await cerrado.json()).produccion.find((r:{id:string})=>r.id===primero).items[0]
      expect(congelado.diferencia).toBe(2)
      expect(congelado.diferenciaRevision).toBeUndefined()
      expect(await testPrisma.cierreDia.findUniqueOrThrow({where:{id:cierre.id}})).toEqual(cierre)
      // Cierre nuevo que sí guardó la revisión: la lectura conserva esa
      // evidencia exacta luego de cerrar, no vuelve al faltante antiguo.
      await testPrisma.cierreDia.delete({where:{id:cierreHistorico}})
      const nuevoCierre=await testPrisma.cierreDia.create({data:{fecha:inicio,stockFinAgua:93,reporte:JSON.parse(JSON.stringify({inventario:{PACA_AGUA:inv}}))}})
      cierreHistorico=nuevoCierre.id
      const nuevoCerrado=await leerProduccion(new NextRequest(`http://localhost/api/produccion?fecha=${fecha}`))
      expect(nuevoCerrado.status).toBe(200)
      expect((await nuevoCerrado.json()).produccion.find((r:{id:string})=>r.id===primero).items[0]).toMatchObject({diferencia:2,diferenciaRevision:{diferencia:0,corregida:true}})
      const legado={...prod1,items:prod1.items.map(it=>({...it,fotoBodega:null}))}
      const revisado=(await calcularInventarioCierre(testPrisma,[legado,prod2],fin)).PACA_AGUA!
      expect(revisado.conteosDelDia.map(c=>c.diferenciaSinEvidencia)).toEqual([true,true])
    }finally{
      if(cierreHistorico)await testPrisma.cierreDia.delete({where:{id:cierreHistorico}})
      await testPrisma.produccion.deleteMany({where:{id:{in:[primero,segundo].filter(Boolean)}}})
      await testPrisma.embarque.delete({where:{id:e.id}})
    }
  })
  it('misión activa: al confirmar historial se sincroniza solo su espejo sin duplicar carga',async()=>{
    const e=await embarque(5,7,'ABIERTO')
    const cliente=await testPrisma.cliente.findFirstOrThrow()
    const pedido=await testPrisma.pedido.create({data:{clienteId:cliente.id,origen:'PEDIDO',canal:'DOMICILIO',estado:'PENDIENTE',estadoEntrega:'PENDIENTE',estadoPago:'ANTICIPADO',total:4600,totalPagado:4600,saldo:0,fecha:inicio,cPacaAguaPed:2,embarqueId:e.id}})
    const pago=await testPrisma.pago.create({data:{pedidoId:pedido.id,metodo:'EFECTIVO',monto:4600,confirmacion:'CONFIRMADO',confirmadoPorId:admin,confirmadoAt:h(12),embarqueId:e.id}})
    const antes=(await construirResumenCierre(testPrisma,fecha)).cierre
    try{
      await testPrisma.$transaction(async tx=>{await conciliarCargaAdmin(tx,admin,await entrada(e,'HISTORIAL'))})
      const actual=await testPrisma.embarque.findUniqueOrThrow({where:{id:e.id},include:{productos:true}})
      expect(actual.pacasAgua).toBe(5)
      expect(actual.productos[0].cargadas).toBe(5)
      await expect(testPrisma.$transaction(tx=>verificarEspejoCarga(tx,e.id,actual.productos))).resolves.toBeUndefined()
      expect(await testPrisma.embarqueCarga.count({where:{embarqueId:e.id}})).toBe(1)
      expect(await testPrisma.embarqueMovimiento.count({where:{embarqueId:e.id}})).toBe(0)
      const despues=(await construirResumenCierre(testPrisma,fecha)).cierre
      expect(despues.totalVentas).toEqual(antes.totalVentas)
      expect(despues.cobrado).toEqual(antes.cobrado)
      expect(despues.comisionesAuto).toEqual(antes.comisionesAuto)
      expect(await testPrisma.pedido.findUniqueOrThrow({where:{id:pedido.id}})).toEqual(pedido)
      expect(await testPrisma.pago.findUniqueOrThrow({where:{id:pago.id}})).toEqual(pago)
    }finally{
      await testPrisma.pedido.delete({where:{id:pedido.id}})
      await testPrisma.embarque.delete({where:{id:e.id}})
    }
  })
})
