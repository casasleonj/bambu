import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { startOfDayBogota } from './dates'
import { logAudit } from './audit'
import { esUsuarioSistema } from './usuario-sistema'
import { MAX_SOPORTE_865 } from './fiado-conciliacion-limites-865'
import { prepararReporteRecuperacion865, proyectarConfirmacionRecuperacion865 } from './fiado-recuperacion-c2a-contract-865'
import { leerEstadoCargoHistorico865 } from './fiado-cargo-historico-865'
import type { TransactionRunner } from './fiado-traslado-prisma'

const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
const hash = (data: unknown) => sha(JSON.stringify(data))
const cents = (n: Prisma.Decimal) => n.mul(100).toNumber()
const decimal = (n: number) => new Prisma.Decimal(n).div(100)
const error = (code: string): never => { throw new Error(code) }
const idValido = (id: string, max = 160) => typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= max
const soporte = (bytes: Uint8Array) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > MAX_SOPORTE_865) error('RECUPERACION_865_EVIDENCIA_INVALIDA')
  return sha(bytes)
}
async function exigirActor(tx: Prisma.TransactionClient, id: string, confirmar = false) {
  if (!idValido(id)) error('RECUPERACION_865_SIN_AUTORIZACION')
  const filas = await tx.$queryRaw<{id:string}[]>`SELECT id FROM "User" WHERE id=${id} FOR SHARE`
  const actor = await tx.user.findUnique({ where: {id},select: {activo:true,rol:true,username:true} })
  if (filas.length !== 1 || !actor?.activo || esUsuarioSistema(actor.username) ||
      !(confirmar ? ['ADMIN'] : ['ADMIN','ASISTENTE']).includes(actor.rol)) error('RECUPERACION_865_SIN_AUTORIZACION')
}
async function raiz(tx: Prisma.TransactionClient, cargoId: string) {
  const c = await tx.fiadoCargoHistorico.findUniqueOrThrow({ where: {id:cargoId},
    select:{id:true,conciliacionId:true,deudaId:true,trabajadorId:true,trabajador:{select:{userId:true}}} })
  return c
}
async function lockRaiz(tx:Prisma.TransactionClient,c:Awaited<ReturnType<typeof raiz>>) {
  await acquireAdvisoryLockTx(tx,'OBLIGACION',c.conciliacionId)
  await acquireAdvisoryLockTx(tx,'DEUDA_TRABAJADOR',c.trabajadorId)
  if((await tx.$queryRaw<{id:string}[]>`SELECT id FROM "DeudaTrabajador" WHERE id=${c.deudaId} FOR UPDATE`).length!==1)
    error('RECUPERACION_865_NEXO_INVALIDO')
  if((await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Trabajador" WHERE id=${c.trabajadorId} FOR SHARE`).length!==1)
    error('RECUPERACION_865_NEXO_INVALIDO')
  const actual=await raiz(tx,c.id)
  if(actual.conciliacionId!==c.conciliacionId||actual.deudaId!==c.deudaId||actual.trabajadorId!==c.trabajadorId)
    error('RECUPERACION_865_VERSION_OBSOLETA')
  return actual
}
const bloquearEvidencia=(tx:Prisma.TransactionClient,digest:string)=>acquireAdvisoryLockTx(tx,'RECOVERY_SOURCE','evidencia865:'+digest)
async function verificarNoReuso(tx:Prisma.TransactionClient,digest:string) {
  const [r,c,b3]=await Promise.all([
    tx.fiadoRecuperacionReporte.count({where:{evidenciaSha256:digest}}),
    tx.fiadoRecuperacionConfirmada.count({where:{evidenciaSha256:digest}}),
    tx.fiadoConciliacionSoporte.count({where:{sha256:digest}}),
  ])
  if(r+c+b3>0) error('RECUPERACION_865_EVIDENCIA_REUTILIZADA')
}
function exigirLaboratorio(fuenteId?:string) {
  if(process.env.NODE_ENV!=='test'||(fuenteId!==undefined&&!/^QA865:[A-Za-z0-9._:/-]+$/.test(fuenteId)))
    error('RECUPERACION_865_ACTIVACION_BLOQUEADA')
}
/** La única entrada productiva sigue cerrada. No exponer al cliente
 * comandos de prueba, ni tratar una captura o hash como acreditación. */
export async function ejecutarRecuperacion865():Promise<never>{
  return error('RECUPERACION_865_ACTIVACION_BLOQUEADA')
}
export type ReportarRecuperacionLaboratorio865 = {
  cargoId:string;requestKey:string;actorId:string;montoCentavos:number;metodo:string;fuenteId:string;ocurridoAt:string;evidencia:Uint8Array
}
export async function reportarRecuperacionParaPruebas865(runner:TransactionRunner,input:ReportarRecuperacionLaboratorio865){
  exigirLaboratorio(input.fuenteId)
  const {evidencia,...campos}=input
  const ahora=new Date()
  const r=prepararReporteRecuperacion865({...campos,evidenciaSha256:soporte(evidencia)},ahora)
  return runner.$transaction(async tx=>{
    await acquireAdvisoryLockTx(tx,'RECOVERY_SOURCE',r.fuenteKey)
    await bloquearEvidencia(tx,r.evidenciaSha256)
    const c=await lockRaiz(tx,await raiz(tx,r.cargoId))
    await exigirActor(tx,r.actorId)
    if(c.trabajador.userId===r.actorId) error('RECUPERACION_865_SIN_AUTORIZACION')
    const previo=await tx.fiadoRecuperacionReporte.findUnique({where:{requestKey:r.requestKey}})
    if(previo){
      if(previo.fingerprint!==r.fingerprint) error('RECUPERACION_865_CONFLICTO')
      return {reporteId:previo.id,deduped:true}
    }
    if(await tx.fiadoRecuperacionReporte.count({where:{fuenteKey:r.fuenteKey}})) error('RECUPERACION_865_FUENTE_REUTILIZADA')
    await verificarNoReuso(tx,r.evidenciaSha256)
    await leerEstadoCargoHistorico865(tx,c.id)
    const {montoCentavos,ocurridoAt,...registro}=r
    const fila=await tx.fiadoRecuperacionReporte.create({data:{...registro,monto:decimal(montoCentavos),evidencia:new Uint8Array(evidencia),
      ocurridoAt:new Date(ocurridoAt),createdAt:ahora}})
    await logAudit({id:'reporte-recuperacion865:'+r.requestKey,entidad:'FiadoRecuperacionReporte',registroId:fila.id,accion:'CREATE',usuarioId:r.actorId,
      datos:{operacion:'REPORTE_RECUPERACION_FIADO_865',cargoId:c.id,montoCentavos:r.montoCentavos,metodo:r.metodo,fuenteKey:r.fuenteKey}},tx)
    return {reporteId:fila.id,deduped:false}
  })
}
export async function leerPropuestaRecuperacion865(tx:Prisma.TransactionClient,reporteId:string){
  const r=await tx.fiadoRecuperacionReporte.findUniqueOrThrow({where:{id:reporteId},select:{
    id:true,cargoId:true,fingerprint:true,monto:true,confirmacion:{select:{id:true}}}})
  const p=await leerEstadoCargoHistorico865(tx,r.cargoId)
  const version=hash([r.id,r.fingerprint,p.principal,p.pendiente,p.recuperado,r.confirmacion?.id??null])
  return {reporteId,version,pendienteCentavos:p.pendiente,montoCentavos:cents(r.monto),confirmada:!!r.confirmacion}
}
export interface ReciboVerificadoLaboratorio865 {
  fuenteId:string; montoCentavos:number; metodo:string; ocurridoAt:string; evidencia:Uint8Array
}
export interface ConfirmarRecuperacionLaboratorio865 {
  reporteId:string;requestKey:string;actorId:string;version:string;fuente:ReciboVerificadoLaboratorio865
}
export async function confirmarRecuperacionParaPruebas865(runner:TransactionRunner,input:ConfirmarRecuperacionLaboratorio865){
  exigirLaboratorio(input.fuente.fuenteId)
  if(!idValido(input.reporteId)||!idValido(input.requestKey,256)||!/^[a-f0-9]{64}$/.test(input.version))error('RECUPERACION_865_REPORTE_INVALIDO')
  const verificacion=soporte(input.fuente.evidencia)
  const fingerprint=hash([input.reporteId,input.requestKey,input.actorId,input.version,input.fuente.fuenteId,
    input.fuente.montoCentavos,input.fuente.metodo,input.fuente.ocurridoAt,verificacion])
  return runner.$transaction(async tx=>{
    const p=await tx.fiadoRecuperacionReporte.findUniqueOrThrow({where:{id:input.reporteId}})
    exigirLaboratorio(p.fuenteId)
    const ahora=new Date()
    const fecha=startOfDayBogota(ahora.toLocaleDateString('en-CA',{timeZone:'America/Bogota'}))
    await acquireAdvisoryLockTx(tx,'CIERRE',fecha.toISOString())
    await acquireAdvisoryLockTx(tx,'RECOVERY_SOURCE',p.fuenteKey)
    await bloquearEvidencia(tx,verificacion)
    const c=await lockRaiz(tx,await raiz(tx,p.cargoId))
    await exigirActor(tx,input.actorId,true)
    if(c.trabajador.userId===input.actorId)error('RECUPERACION_865_SIN_AUTORIZACION')
    const previo=await tx.fiadoRecuperacionConfirmada.findUnique({where:{requestKey:input.requestKey}})
    if(previo){
      if(previo.fingerprint!==fingerprint)error('RECUPERACION_865_CONFLICTO')
      await leerEstadoCargoHistorico865(tx,c.id)
      return {confirmacionId:previo.id,abonoId:previo.abonoId,deduped:true}
    }
    if(await tx.fiadoRecuperacionConfirmada.count({where:{reporteId:p.id}}))error('RECUPERACION_865_FUENTE_REUTILIZADA')
    await verificarNoReuso(tx,verificacion)
    const r=prepararReporteRecuperacion865({cargoId:p.cargoId,requestKey:p.requestKey,actorId:p.actorId,montoCentavos:cents(p.monto),
      metodo:p.metodo,fuenteId:p.fuenteId,evidenciaSha256:p.evidenciaSha256,ocurridoAt:p.ocurridoAt.toISOString()},ahora)
    if(p.fingerprint!==r.fingerprint||p.fuenteKey!==r.fuenteKey||soporte(p.evidencia)!==p.evidenciaSha256)error('RECUPERACION_865_REPORTE_INCONSISTENTE')
    // Exclusivamente fixture QA: la fuente sintética independiente debe
    // afirmar exactamente este recibo. Un identificador legado existente es
    // rechazo, nunca deduplicar por importe. La prueba global bancaria y de
    // comprobantes comerciales sigue faltando: sin activación.
    const f=input.fuente
    const [pago,abono,deudaAbono]=await Promise.all([
      tx.pago.count({where:{id:f.fuenteId}}),tx.abono.count({where:{id:f.fuenteId}}),tx.abonoDeuda.count({where:{id:f.fuenteId}})])
    const acreditada=f.fuenteId===p.fuenteId&&f.montoCentavos===cents(p.monto)&&f.metodo===p.metodo&&
      f.ocurridoAt===p.ocurridoAt.toISOString()&&pago+abono+deudaAbono===0
    const propuesta=await leerPropuestaRecuperacion865(tx,p.id)
    const d=proyectarConfirmacionRecuperacion865(r,{pendienteCentavos:propuesta.pendienteCentavos,confirmadoAt:ahora,
      fuenteNoContabilizada:acreditada,jornadaAbierta:!await tx.cierreDia.findUnique({where:{fecha},select:{id:true}}),
      evidenciaVerificacionSha256:verificacion,versionEsperada:input.version,versionActual:propuesta.version})
    const abonoId=randomUUID()
    const evento=await tx.fiadoRecuperacionConfirmada.create({data:{reporteId:p.id,abonoId,actorId:input.actorId,requestKey:input.requestKey,
      fingerprint,previewVersion:input.version,evidenciaSha256:verificacion,evidencia:new Uint8Array(f.evidencia),monto:decimal(d.montoCentavos),
      saldoAntes:decimal(d.saldoAntes),saldoDespues:decimal(d.saldoDespues),confirmadoAt:ahora,createdAt:ahora,
      fechaContable:new Date(d.fechaContable+'T00:00:00Z')}})
    await tx.abonoDeuda.create({data:{id:abonoId,deudaId:c.deudaId,monto:evento.monto,metodo:p.metodo,fecha:ahora,registradoPorId:input.actorId}})
    const cambio=await tx.deudaTrabajador.updateMany({where:{id:c.deudaId,montoPendiente:evento.saldoAntes},data:{montoPendiente:evento.saldoDespues}})
    if(cambio.count!==1)error('RECUPERACION_865_VERSION_OBSOLETA')
    await logAudit({id:'recuperacion-fiado865:'+input.requestKey,entidad:'AbonoDeuda',registroId:abonoId,accion:'CREATE',usuarioId:input.actorId,
      datos:{operacion:'RECUPERACION_FIADO_865',confirmacionId:evento.id,reporteId:p.id,cargoId:c.id,metodo:p.metodo,montoCentavos:d.montoCentavos,
        saldoAntes:d.saldoAntes,saldoDespues:d.saldoDespues,fechaContable:d.fechaContable,fuenteKey:p.fuenteKey}},tx)
    await leerEstadoCargoHistorico865(tx,c.id)
    return {confirmacionId:evento.id,abonoId,deduped:false}
  })
}
