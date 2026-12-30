import { createHash } from 'node:crypto'

const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const id=(x:unknown):x is string=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=160
const money=(x:number)=>Number.isSafeInteger(x)&&x>=0&&x<=9_999_999_999
const sha=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const validDate=(d:Date)=>d instanceof Date&&Number.isFinite(+d)
const dia=(d:Date)=>d.toLocaleDateString('en-CA',{timeZone:'America/Bogota'})

/** Contrato interno de rectificación: datos derivados y verificados, no
 * booleanos que un cliente pueda afirmar por API. Sigue inactivo. Un
 * proyecto de devolución no equivale a dinero efectivamente restituido. */
export interface ReversionRecuperacion865 {
  originalTipo:'ABONO_CONFIRMADO'|'DEDUCCION_PAGADA'
  originalId:string
  cargoId:string
  principalCentavos:number
  recuperadoNetoCentavos:number
  pendienteCentavos:number
  originalCentavos:number
  reversionPreviaCentavos:number
  montoCentavos:number
  actorId:string
  autorizadoPorId:string
  autorizacionAcreditada:boolean
  motivo:string
  evidenciaOriginalSha256:string
  evidenciaCorreccionSha256:string
  fuenteCorreccionId:string
  fuenteCorreccionAcreditada:boolean
  fuenteCorreccionYaAplicada:boolean
  tipoCorreccion:'RECTIFICACION_SIN_MOVIMIENTO'|'RESTITUCION_EFECTIVA'
  efectoContableAcreditado:boolean
  ocurridoAt:Date
  confirmadoAt:Date
  jornadaAbierta:boolean
}

export function proyectarReversionRecuperacion865(r:ReversionRecuperacion865) {
  if(![r.originalId,r.cargoId,r.actorId,r.autorizadoPorId,r.fuenteCorreccionId].every(id)||
     !['ABONO_CONFIRMADO','DEDUCCION_PAGADA'].includes(r.originalTipo)||
     !['RECTIFICACION_SIN_MOVIMIENTO','RESTITUCION_EFECTIVA'].includes(r.tipoCorreccion)||
     typeof r.motivo!=='string'||r.motivo.trim().length<4||r.motivo.length>500||
     ![r.principalCentavos,r.recuperadoNetoCentavos,r.pendienteCentavos,r.originalCentavos,r.reversionPreviaCentavos,r.montoCentavos].every(money)||
     r.principalCentavos<=0||r.originalCentavos<=0||r.montoCentavos<=0||r.originalCentavos>r.principalCentavos||
     r.recuperadoNetoCentavos+r.pendienteCentavos!==r.principalCentavos)
    throw new Error('REVERSION_865_INCONSISTENTE')
  if(r.autorizacionAcreditada!==true||r.fuenteCorreccionAcreditada!==true||r.efectoContableAcreditado!==true||
     r.fuenteCorreccionYaAplicada!==false||!sha(r.evidenciaOriginalSha256)||!sha(r.evidenciaCorreccionSha256)||
     r.evidenciaOriginalSha256===r.evidenciaCorreccionSha256)
    throw new Error('REVERSION_865_EVIDENCIA_POR_REVISAR')
  if(!validDate(r.ocurridoAt)||!validDate(r.confirmadoAt)||+r.ocurridoAt>+r.confirmadoAt||
     dia(r.ocurridoAt)!==dia(r.confirmadoAt)||r.jornadaAbierta!==true)
    throw new Error('REVERSION_865_FECHA_POR_REVISAR')
  if(r.reversionPreviaCentavos+r.montoCentavos>r.originalCentavos||r.montoCentavos>r.recuperadoNetoCentavos)
    throw new Error('REVERSION_865_MONTO_INSUFICIENTE')
  const fuenteKey=hash(['REVERSION_865_FUENTE',r.fuenteCorreccionId.toUpperCase()])
  const fingerprint=hash([r.originalTipo,r.originalId,r.cargoId,r.actorId,r.autorizadoPorId,r.motivo.trim(),r.tipoCorreccion,
    r.montoCentavos,fuenteKey,r.evidenciaCorreccionSha256,r.ocurridoAt.toISOString()])
  return {fuenteKey,fingerprint,fechaContable:dia(r.confirmadoAt),saldoAntes:r.pendienteCentavos,
    saldoDespues:r.pendienteCentavos+r.montoCentavos,recuperacionNeta:r.recuperadoNetoCentavos-r.montoCentavos,
    montoCentavos:r.montoCentavos,ingresoCajaCentavos:0,egresoCajaCentavos:0,carteraClienteCentavos:0}
}

/** Proyección neta después de acreditar cada original y reversión en la
 * persistencia. Un reporte sin confirmación no integra este conjunto.
 * El lector productivo aún debe acreditar fuente contable y autorización;
 * el contrato no las sustituye ni fabrica un ajuste de Caja. */
export function proyectarNetoRecuperaciones865(principalCentavos:number,
  originales:ReadonlyArray<{tipo:'ABONO_CONFIRMADO'|'DEDUCCION_PAGADA';id:string;montoCentavos:number}>,
  reversos:ReadonlyArray<{id:string;originalTipo:'ABONO_CONFIRMADO'|'DEDUCCION_PAGADA';originalId:string;montoCentavos:number}>) {
  if(!money(principalCentavos)||principalCentavos<=0)throw new Error('REVERSION_865_INCONSISTENTE')
  const ident=(tipo:string,originalId:string)=>JSON.stringify([tipo,originalId])
  const originalesPorId=new Map<string,number>()
  const tipos=['ABONO_CONFIRMADO','DEDUCCION_PAGADA']
  let bruto=0,revertido=0
  for(const o of originales){
    const key=ident(o.tipo,o.id)
    if(!tipos.includes(o.tipo)||!id(o.id)||!money(o.montoCentavos)||o.montoCentavos<=0||originalesPorId.has(key))
      throw new Error('REVERSION_865_INCONSISTENTE')
    originalesPorId.set(key,o.montoCentavos)
    bruto+=o.montoCentavos
  }
  const usados=new Set<string>(),aplicados=new Map<string,number>()
  for(const r of reversos){
    const key=ident(r.originalTipo,r.originalId),original=originalesPorId.get(key)
    if(!id(r.id)||!id(r.originalId)||!tipos.includes(r.originalTipo)||!money(r.montoCentavos)||r.montoCentavos<=0||usados.has(r.id)||original===undefined)
      throw new Error('REVERSION_865_INCONSISTENTE')
    const total=(aplicados.get(key)??0)+r.montoCentavos
    if(total>original)throw new Error('REVERSION_865_MONTO_INSUFICIENTE')
    usados.add(r.id);aplicados.set(key,total);revertido+=r.montoCentavos
  }
  const neto=bruto-revertido
  if(!Number.isSafeInteger(bruto)||!Number.isSafeInteger(revertido)||!money(neto)||neto>principalCentavos)
    throw new Error('REVERSION_865_INCONSISTENTE')
  return {principalCentavos,brutoCentavos:bruto,revertidoCentavos:revertido,recuperadoNetoCentavos:neto,pendienteCentavos:principalCentavos-neto}
}
