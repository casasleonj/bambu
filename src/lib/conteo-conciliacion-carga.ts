import { correccionesPreviasAlConteo, type CambioDocumental } from './conciliacion-carga'
import { interpretarFotoBodega } from './foto-bodega'
import type { Prisma } from '@prisma/client'
import { ordenarProduccionTardia } from './produccion-previas'
import { dayInBogota } from './date-helpers'

/** La diferencia histórica no se edita. Solo el día aún abierto puede
 * mostrar la diferencia derivada con la evidencia documental verificada. */
export interface RevisionDiferencia { diferencia:number; sinEvidencia?:true; corregida?:true; produccionTardia?:true }
export interface ProduccionRevisionTurno {
  id:string; turno:string; fecha?:Date; createdAt:Date; conteoFinalAlcance?:string|null
  items:{producto:string; producido?:number; rotas?:number; filtradas?:number; consumoInterno?:number}[]
}
export function revisarDiferenciaDocumental(args: {
  producto:string
  inicio:Date
  conteoAt?:Date|null
  registradoAt:Date
  diferencia:number
  fotoBodega?:Prisma.JsonValue|null
  correcciones?:CambioDocumental[]
}): RevisionDiferencia {
  const foto=interpretarFotoBodega(args.fotoBodega??null)
  const corte=args.conteoAt??args.registradoAt
  const correcciones=(args.correcciones??[]).filter(c=>c.producto===args.producto && +c.efectiva>=+args.inicio && +c.efectiva<=+corte)
  if (!correcciones.length) return { diferencia:args.diferencia }
  // Un registro legado no demuestra qué salidas usó para su diferencia.
  // No recalcular por coincidencia de fecha ni atribuirle un faltante.
  if (correcciones.some(c=>c.sinEvidencia) || !foto || !args.conteoAt || Date.parse(foto.corte)!==+corte || foto.incierta ||
      (!foto.correccionesCarga && +corte===+args.inicio+86_400_000-1))
    return { diferencia:args.diferencia, sinEvidencia:true }
  const delta=correccionesPreviasAlConteo(correcciones,args.producto,foto.corte,foto.correccionesCarga)
  return delta===0 ? {diferencia:args.diferencia} : {diferencia:args.diferencia-delta,corregida:true}
}

/** La jornada cerrada se lee del corte guardado, nunca de conciliaciones
 * posteriores. Un cierre anterior a esta evidencia conserva su registro. */
export function revisionConteoGuardada(reporte:Prisma.JsonValue|null, producto:string, produccionId:string, diferencia:number):
  ReturnType<typeof revisarDiferenciaDocumental> | undefined {
  if(!reporte || typeof reporte!=='object' || Array.isArray(reporte))return
  const inventario=reporte.inventario
  if(!inventario || typeof inventario!=='object'||Array.isArray(inventario))return
  const item=inventario[producto]
  if(!item || typeof item!=='object'||Array.isArray(item)||!Array.isArray(item.conteosDelDia))return
  const c=item.conteosDelDia.find(c=>c && typeof c==='object' && !Array.isArray(c) && c.produccionId===produccionId)
  if(!c || typeof c!=='object' || Array.isArray(c))return
  const produccionTardia=c.diferenciaRevisionProduccion===true?{produccionTardia:true as const}:{}
  if(c.diferenciaAcumuladaSinEvidencia===true)return {diferencia,sinEvidencia:true,...produccionTardia}
  if(c.diferenciaRegistrada!==diferencia || typeof c.diferenciaAcumulada!=='number'||
    !Number.isSafeInteger(c.diferenciaAcumulada) || c.diferenciaAcumulada===diferencia)return
  return {diferencia:c.diferenciaAcumulada,corregida:true,...produccionTardia}
}

/** Una producción anterior declarada, registrada después, cambia el esperado
 * de un conteo DIA, no el conteo observado. Si no prueba el orden, abstenerse
 * de atribuir un faltante de turno. Nunca reescribe la diferencia guardada. */
export function revisarDiferenciaProduccionTardia(revision:RevisionDiferencia,args:{
  produccion:ProduccionRevisionTurno; producto:string; inicio:Date;
  conteoAt?:Date|null; fotoBodega?:Prisma.JsonValue|null; registros:readonly ProduccionRevisionTurno[]
}):RevisionDiferencia {
  const foto=interpretarFotoBodega(args.fotoBodega??null)
  const corte=args.conteoAt??args.produccion.createdAt
  const captura=foto?.capturadaEn?Date.parse(foto.capturadaEn):+corte
  const fin=new Date(+args.inicio+86_400_000)
  let ajuste=0,incierta=false
  for(const p of args.registros){
    if(p.id===args.produccion.id||dayInBogota(p.fecha??p.createdAt)!==dayInBogota(args.inicio)||+p.createdAt<=captura)continue
    const neto=p.items.filter(i=>i.producto===args.producto).reduce((n,i)=>n+(i.producido??0)-(i.rotas??0)-(i.filtradas??0)-(i.consumoInterno??0),0)
    if(!neto)continue
    const orden=ordenarProduccionTardia(args.produccion.turno,p.turno,p.createdAt,fin)
    if(orden==='POSTERIOR')continue
    if(orden==='ANTERIOR' && args.produccion.conteoFinalAlcance==='DIA' && foto && args.conteoAt && !foto.incierta && Date.parse(foto.corte)===+corte)
      ajuste+=neto
    else incierta=true
  }
  if(incierta)return {...revision,sinEvidencia:true,produccionTardia:true}
  if(!ajuste)return revision
  return {...revision,diferencia:revision.diferencia+ajuste,corregida:true,produccionTardia:true}
}
