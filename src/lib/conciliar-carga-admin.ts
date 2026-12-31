import { ReservaParcialError } from '@/modules/embarques/domain/services/reserva-parcial.service'
import { EvidenciaEntregaMisionError, MENSAJE_ENTREGA_MISION_SIN_EVIDENCIA } from './entregado-misiones-anteriores'
import type { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { dateRangeForDay, dayInBogota, todayInBogota } from './date-helpers'
import { PRODUCTOS_INVENTARIO, type ProductoInventario } from './salidas-fabrica'
import { seleccionarFuenteCarga, filtroEdicionCarga, leerConciliacionesCarga, proyectarCarga, huellaConciliacion, huellaEvidenciaProducto, ENTIDAD_CONCILIACION_CARGA, type CorreccionCarga } from './conciliacion-carga'
import { calcularDisponibilidadFisicaPrisma } from '@/modules/embarques/domain/services/disponibilidad-fisica.service'
import { SalidasMisionService } from '@/modules/embarques/domain/services/salidas-mision.service'

export class ConciliacionCargaError extends Error {
  constructor(message: string, readonly status = 409) { super(message) }
}

export async function cargasPorConciliar(db: Prisma.TransactionClient, fecha: string) {
  const {gte,lt} = dateRangeForDay(fecha)
  const cierrePrevio = await db.cierreDia.findFirst({where:{fecha:{lt:gte}}, orderBy:{fecha:'desc'},select:{fecha:true,createdAt:true}})
  // La fecha de un cierre previo es el ancla; una carga antigua que regresó
  // durante los días abiertos sigue siendo relevante.
  const desde = cierrePrevio ? new Date(Math.min(+gte, +cierrePrevio.createdAt, +dateRangeForDay(dayInBogota(cierrePrevio.fecha)).lt)) : gte
  const filas = await db.embarque.findMany({where:{estado:{not:'CANCELADO'}, cargas:{some:{}}, OR:[
    {estado:{in:['ABIERTO','EN_RUTA']}},
    {cargas:{some:{createdAt:{gte:desde,lt}}}},
    {horaLlegada:{gte:desde,lt}},
    {movimientos:{some:{...filtroEdicionCarga,createdAt:{gte:desde,lt}}}},
  ]},select:{...seleccionarFuenteCarga,numeroDia:true,fecha:true,trabajador:{select:{nombre:true}}},orderBy:{fecha:'asc'}})
  const registros = await leerConciliacionesCarga(db, filas.map(e=>e.id))
  return filas.flatMap(e=>PRODUCTOS_INVENTARIO.flatMap(producto=>{
    const p = proyectarCarga(e,producto,registros)
    if (!p.discrepancia && !p.invalida) return []
    return [{ embarqueId:e.id, numeroDia:e.numeroDia, fecha:dayInBogota(e.fecha), repartidor:e.trabajador.nombre,
      producto, historial:p.historial, espejo:p.espejo, huella:huellaConciliacion(p), invalida:p.invalida,
      cargas:p.cargas.map(c=>({id:c.cargaId,fecha:c.fecha.toISOString(),cantidad:c.cantidad})) }]
  }))
}
export type CargaPorConciliar = Awaited<ReturnType<typeof cargasPorConciliar>>[number]

export interface ConciliarCargaInput {
  embarqueId: string
  producto: ProductoInventario
  eleccion: 'HISTORIAL'|'REGISTRO'
  cargaId?: string
  evidencia: string
  huella: string
  referencia: string
}

/** El cierre de día y la modificación de carga ven el cambio completo o
 * ninguno. No se escribe una devolución, una venta, un faltante ni un cierre. */
export async function conciliarCargaAdmin(tx: Prisma.TransactionClient, actorId: string, i: ConciliarCargaInput) {
  const [actor] = await tx.$queryRaw<Array<{rol:string;activo:boolean}>>`SELECT rol,activo FROM "User" WHERE id=${actorId} FOR SHARE`
  if (!actor?.activo || actor.rol !== 'ADMIN') throw new ConciliacionCargaError('Solo el administrador puede conciliar la carga.',403)
  if (i.evidencia.trim().length < 10 || i.evidencia.trim().length > 500) throw new ConciliacionCargaError('Indica el comprobante o documento utilizado para verificar la carga.',400)
  const inicial = await tx.embarque.findUnique({where:{id:i.embarqueId},select:seleccionarFuenteCarga})
  if (!inicial) throw new ConciliacionCargaError('Embarque no encontrado.',404)
  // Todo día abierto que pueda arrastrar la corrección lleva el mismo lock
  // que el cierre y Producción. Orden de días ascendente, después misión.
  const hoy = dateRangeForDay(todayInBogota()).gte
  const cierrePrevio = await tx.cierreDia.findFirst({orderBy:{fecha:'desc'},select:{fecha:true}})
  const menor = inicial.cargas.reduce((d,c)=>+c.createdAt < +d ? c.createdAt : d,hoy)
  const origen = cierrePrevio ? Math.max(+dateRangeForDay(dayInBogota(cierrePrevio.fecha)).lt,+dateRangeForDay(dayInBogota(menor)).gte) : +dateRangeForDay(dayInBogota(menor)).gte
  // Guardar múltiples días en una sola consulta, orden explícito anti-deadlock.
  if (origen <= +hoy) {
    const llaves = Array.from({length:Math.floor((+hoy-origen)/86_400_000)+1},(_,j)=>'CIERRE:'+new Date(origen+j*86_400_000).toISOString())
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(k,0))::text FROM unnest(${llaves}::text[]) WITH ORDINALITY AS d(k,n) ORDER BY n`
  }
  await acquireAdvisoryLockTx(tx,'CIERRE',i.embarqueId)
  await acquireAdvisoryLockTx(tx,'EMBARQUE_CARGA',i.embarqueId)
  const id = 'conciliacion-carga:'+i.referencia
  const anterior = await tx.historial.findUnique({where:{id}})
  if (anterior) {
    const a = JSON.parse(anterior.datos) as CorreccionCarga
    if (anterior.entidad===ENTIDAD_CONCILIACION_CARGA && anterior.registroId===i.embarqueId && anterior.usuarioId===actorId && a.producto===i.producto && a.huella===i.huella && a.evidencia===i.evidencia.trim() &&
        a.cargaId===(i.eleccion==='HISTORIAL'?null:i.cargaId)) return {deduped:true}
    throw new ConciliacionCargaError('La referencia pertenece a otra conciliación.')
  }
  const e = await tx.embarque.findUnique({where:{id:i.embarqueId},select:seleccionarFuenteCarga})
  if (!e || e.estado==='CANCELADO') throw new ConciliacionCargaError('Este embarque no puede conciliarse.')
  const registros = await leerConciliacionesCarga(tx,[e.id])
  const p = proyectarCarga(e,i.producto,registros)
  if (p.invalida || !p.discrepancia || huellaConciliacion(p)!==i.huella)
    throw new ConciliacionCargaError('La evidencia cambió o ya fue conciliada. Vuelve a consultar.')
  const c = p.cargas.find(c=>c.cargaId===i.cargaId)
  if (i.eleccion==='REGISTRO' && !c) throw new ConciliacionCargaError('Identifica la carga exacta que demuestra el comprobante.',400)
  if (i.eleccion==='HISTORIAL' && i.cargaId) throw new ConciliacionCargaError('No selecciona una carga al confirmar el historial.',400)
  const delta = i.eleccion==='REGISTRO' ? p.espejo-p.historial : 0
  const cantidad = (c?.cantidad ?? p.historial)+delta
  const verificada = p.historial+delta
  if (cantidad<0 || verificada<0) throw new ConciliacionCargaError('La cantidad verificada no es compatible con esta carga.')
  const espejo = e.productos.find(pr=>pr.producto===i.producto)
  // Serializa entregas concurrentes de los pedidos vinculados a la misión.
  await new SalidasMisionService().bloquearPedidos(tx,e.id)
  // Nunca validar una carga inferior a las salidas/retornos demostrados.
  const fisica = await calcularDisponibilidadFisicaPrisma(tx,e.id).catch(error => {
    if (error instanceof ReservaParcialError) throw new ConciliacionCargaError('Revisa la asignación parcial del pedido antes de conciliar la carga.')
    if (error instanceof EvidenciaEntregaMisionError) throw new ConciliacionCargaError(MENSAJE_ENTREGA_MISION_SIN_EVIDENCIA)
    throw error
  })
  if (fisica.custodia[i.producto]+delta < (espejo?.devueltas ?? 0) || verificada < (espejo?.devueltas ?? 0)+(espejo?.rotas ?? 0))
    throw new ConciliacionCargaError('La cantidad comprobada es inferior a lo que ya salió o regresó. Revisa el documento.')
  const datos: CorreccionCarga = {version:1, producto:i.producto,cargaId:c?.cargaId??null, fechaEfectiva:c?.fecha.toISOString()??null,
    antes:c?.cantidad??p.historial,despues:cantidad,totalAntes:p.historial,espejoAntes:p.espejo,
    evidencia:i.evidencia.trim(),referencia:i.referencia,huella:i.huella,huellaEvidencia:huellaEvidenciaProducto(p)}
  await tx.historial.create({data:{id,entidad:ENTIDAD_CONCILIACION_CARGA,registroId:e.id,accion:'CREATE',usuarioId:actorId,datos:JSON.stringify(datos)}})
  // La misión cerrada conserva su espejo de origen y no se reabre. Solo
  // sincronizar las proyecciones de compatibilidad de una misión abierta.
  if (e.estado!=='CERRADO' && verificada!==p.espejo) {
    const where = {embarqueId_producto:{embarqueId:e.id,producto:i.producto}}
    await tx.embarqueProducto.upsert({where,create:{embarqueId:e.id,producto:i.producto,cargadas:verificada},update:{cargadas:verificada}})
    if (i.producto==='PACA_AGUA'||i.producto==='PACA_HIELO')
      await tx.embarque.update({where:{id:e.id},data:i.producto==='PACA_AGUA'?{pacasAgua:verificada}:{pacasHielo:verificada}})
  }
  return {deduped:false}
}
