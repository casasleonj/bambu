import { randomUUID, createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { fixture, ejecutor, abrirSoloTx, solicitud } from './fiado-c1-fixture'
import { executeFiadoHistoricalChargeForTests865 } from '../../fiado-cargo-historico-865'
import { reportarRecuperacionParaPruebas865, confirmarRecuperacionParaPruebas865, leerPropuestaRecuperacion865 } from '../../fiado-recuperacion-c2a-865'

export const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
export const bytes=(s:string)=>new Uint8Array(Buffer.from('QA865 '+s))
export const sha=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex')
export async function caso(tx:Prisma.TransactionClient){
  const f=await fixture(tx),run=ejecutor(tx)
  await abrirSoloTx(tx)
  const cargo=await executeFiadoHistoricalChargeForTests865(run,await solicitud(tx,f))
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoRecuperacionReporte" DROP CONSTRAINT chk_865_recuperacion_reporte_inactivo')
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoRecuperacionConfirmada" DROP CONSTRAINT chk_865_recuperacion_confirmada_inactiva')
  const key=randomUUID(),ocurridoAt=new Date().toISOString()
  const r={cargoId:cargo.cargoId,actorId:f.admin.id,requestKey:key,fuenteId:'QA865:'+key,metodo:'NEQUI',montoCentavos:1000000,ocurridoAt,evidencia:bytes(key)}
  const a=await reportarRecuperacionParaPruebas865(run,r)
  const propuesta=await leerPropuestaRecuperacion865(tx,a.reporteId)
  const confirmado=await confirmarRecuperacionParaPruebas865(run,{reporteId:a.reporteId,actorId:f.admin.id,requestKey:randomUUID(),version:propuesta.version,
    fuente:{fuenteId:r.fuenteId,metodo:r.metodo,montoCentavos:r.montoCentavos,ocurridoAt:r.ocurridoAt,evidencia:bytes('confirmar '+key)}})
  await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
  await tx.$executeRawUnsafe('SET CONSTRAINTS ALL DEFERRED')
  const id=randomUUID(),requestKey=randomUUID(),fuenteId='QA865:REV:'+requestKey,evidencia=bytes('reversión '+id)
  const data={id,cargoId:cargo.cargoId,recuperacionId:confirmado.confirmacionId,actorId:f.otro.id,requestKey,fuenteId,
    fuenteKey:hash(['REVERSION_865_FUENTE',fuenteId.toUpperCase()]),fingerprint:hash([id]),motivo:'Corrección acreditada en laboratorio',
    tipoCorreccion:'RECTIFICACION_SIN_MOVIMIENTO',monto:10000,evidencia,evidenciaSha256:sha(evidencia),ocurridoAt:new Date(),createdAt:new Date()}
  return {f,run,cargo,data,original:r}
}
type Caso=Awaited<ReturnType<typeof caso>>
export type CasoReporte=Omit<Caso,'data'>&{data:Omit<Caso['data'],'recuperacionId'>&{recuperacionId?:string|null;deduccionCargoId?:string|null}}
export async function abrirReporte(tx:Prisma.TransactionClient){await tx.$executeRawUnsafe('ALTER TABLE "FiadoReversionReporte" DROP CONSTRAINT chk_865_reversion_reporte_inactivo')}
export async function registrar(tx:Prisma.TransactionClient,c:CasoReporte){
  await tx.fiadoReversionReporte.create({data:c.data})
  await tx.historial.create({data:{id:'reporte-reversion865:'+c.data.requestKey,entidad:'FiadoReversionReporte',registroId:c.data.id,accion:'CREATE',usuarioId:c.data.actorId,
   datos:JSON.stringify({operacion:'REPORTE_REVERSION_FIADO_865',fuenteKey:c.data.fuenteKey})}})
  await tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_reversion_reporte_completo IMMEDIATE')
}
export async function acreditarQA(tx:Prisma.TransactionClient,c:CasoReporte,opts:{soporteIncorrecto?:boolean;saldoAntes?:number}={}){
  const id=randomUUID(),requestKey='QA865-REV:'+id,autorizacionRef='QA865:REV-AUTH:'+id.toUpperCase(),fuenteContableId='QA865:REV-CONT:'+id.toUpperCase()
  const evidencia=bytes('confirmación '+id),soporteContable=bytes('soporte independiente '+id),fuenteContableKey=hash(['REVERSION_865_CONTABLE',fuenteContableId.toUpperCase()])
  // La hora de acreditación y confirmación procede del mismo reloj de BD,
  // con precisión de milisegundos (la del campo confirmadoAt), no de dos relojes.
  const [reloj]=await tx.$queryRaw<{ahora:Date;dia:string}[]>`SELECT date_trunc('milliseconds',clock_timestamp()) AS ahora,(clock_timestamp() AT TIME ZONE 'America/Bogota')::date::text AS dia`
  const fecha=reloj.dia,montoCentavos=c.data.monto*100
  await tx.historial.create({data:{id:autorizacionRef,entidad:'FiadoReversionAutorizacionQA',registroId:c.data.id,accion:'CREATE',usuarioId:c.f.admin.id,fecha:reloj.ahora,
   datos:JSON.stringify({operacion:'QA865_REVERSION_AUTORIZADA',reporteId:c.data.id,cargoId:c.cargo.cargoId,montoCentavos,tipoCorreccion:c.data.tipoCorreccion,fuenteContableId})}})
  await tx.historial.create({data:{id:fuenteContableId,entidad:'FiadoReversionFuenteContableQA',registroId:c.data.id,accion:'CREATE',usuarioId:c.f.admin.id,fecha:reloj.ahora,
   datos:JSON.stringify({operacion:'QA865_REVERSION_CONTABLE',reporteId:c.data.id,cargoId:c.cargo.cargoId,montoCentavos,tipoCorreccion:c.data.tipoCorreccion,
    soporteSha256:opts.soporteIncorrecto?'a'.repeat(64):sha(soporteContable),autorizacionRef,fuenteContableKey,fechaContable:fecha})}})
  const [confirmacion]=await tx.$queryRaw<{ahora:Date}[]>`SELECT date_trunc('milliseconds',clock_timestamp()) AS ahora`
  return {id,reporteId:c.data.id,actorId:c.f.admin.id,autorizadoPorId:c.f.admin.id,autorizacionRef,fuenteContableId,fuenteContableKey,requestKey,
   fingerprint:hash([id]),previewVersion:hash(['preview',id]),evidencia,evidenciaSha256:sha(evidencia),soporteContable,soporteContableSha256:sha(soporteContable),
   monto:c.data.monto,saldoAntes:opts.saldoAntes??13000,saldoDespues:(opts.saldoAntes??13000)+c.data.monto,confirmadoAt:confirmacion.ahora,createdAt:confirmacion.ahora,fechaContable:new Date(fecha+'T00:00:00Z')}
}
type Confirmacion=Awaited<ReturnType<typeof acreditarQA>>
export async function confirmarQA(tx:Prisma.TransactionClient,c:CasoReporte,f:Confirmacion,opts:{sinAudit?:boolean;sinSaldo?:boolean}={}){
  await tx.fiadoReversionConfirmada.create({data:f})
  if(!opts.sinAudit)await tx.historial.create({data:{id:'confirmacion-reversion865:'+f.requestKey,entidad:'FiadoReversionConfirmada',registroId:f.id,accion:'CREATE',usuarioId:f.actorId,
    datos:JSON.stringify({operacion:'CONFIRMACION_REVERSION_FIADO_865',fuenteContableKey:f.fuenteContableKey,montoCentavos:f.monto*100,reporteId:f.reporteId,autorizacionRef:f.autorizacionRef})}})
  if(!opts.sinSaldo)await tx.deudaTrabajador.update({where:{id:c.cargo.deudaId},data:{montoPendiente:f.saldoDespues}})
  await tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_reversion_confirmada_completa IMMEDIATE')
}
export async function abrirConfirmacionQA(tx:Prisma.TransactionClient){
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoReversionConfirmada" DROP CONSTRAINT chk_865_reversion_confirmada_inactiva')
}
