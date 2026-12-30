import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { logAudit } from './audit'
import { parseDateParam, startOfDayBogota, todayStringBogota } from './dates'
import { comisionDiaConEstado, comisionSelladoresDia } from './comision-pagada'
import { nominaQueCubre } from './nomina-cobertura'
import { calcularDescuentoDelPago, aplicarDeducciones } from './descuento-deuda-db'
import { centavosComision, construirEvidenciaComision, evidenciaProduccion, evidenciaReparto } from './comision-evidencia'
import { dondeParticipa, partesDe, SELECT_PRODUCCION_REPARTO } from './equipo-produccion'
import { calcularEntregaRedondeo, saldoRedondeoTrabajadorCentavos } from './redondeo-pago'
import { proyectarDeduccionPagada865 } from './fiado-recuperacion-c2b-contract-865'
import { leerEstadoCargoHistorico865 } from './fiado-cargo-historico-865'
import type { TransactionRunner } from './fiado-traslado-prisma'

const hash=(d:unknown)=>createHash('sha256').update(JSON.stringify(d)).digest('hex')
const cents=(d:Prisma.Decimal)=>d.mul(100).toNumber()
const pesos=(n:number)=>new Prisma.Decimal(n).div(100)
const error=(code:string):never=>{throw new Error(code)}
const valido=(s:unknown):s is string=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=160

/** C2b no está habilitado en ningún endpoint. */
export async function ejecutarDeduccion865():Promise<never>{return error('DEDUCCION_865_ACTIVACION_BLOQUEADA')}
async function exigirLab(tx:Prisma.TransactionClient,requestKey:string){
  if(process.env.NODE_ENV!=='test'||!/^QA865-C2B:[a-zA-Z0-9-]+$/.test(requestKey))
    error('DEDUCCION_865_ACTIVACION_BLOQUEADA')
  const [v]=await tx.$queryRaw<{db:string;usr:string;dir:string;port:string}[]>`
   SELECT current_database() AS db,current_user AS usr,current_setting('data_directory') AS dir,current_setting('port') AS port
  `
  const local=v.db==='bambu_qa865_c1'&&v.usr==='qa865c1'&&v.port==='55469'&&/\/qa865-c2b\.[A-Za-z0-9]+\/data$/.test(v.dir)
  const ci=process.env.GITHUB_ACTIONS==='true'&&process.env.CI==='true'&&v.db==='bambu'&&v.usr==='bambu'&&v.port==='5432'&&v.dir.startsWith('/var/lib/postgresql/')
  if(!local&&!ci)error('DEDUCCION_865_ACTIVACION_BLOQUEADA')
}
export interface DeduccionNominaLaboratorio865 {
  nominaId:string
  autorizacionId:string
  actorId:string
  requestKey:string
  cargos:readonly {cargoId:string;montoCentavos:number;saldoEsperadoCentavos:number}[]
  netoEsperadoCentavos:number
  metodo:'EFECTIVO'|'NEQUI'|'TRANSFERENCIA'|'DAVIPLATA'
  fueraDeCaja:boolean
}

/** Adaptador de ensayo. Prepara y paga la liquidación en la misma transacción;
 * no se conecta a la ruta de nómina vigente, no sustituye el cálculo de
 * obligación laboral ni acredita una entrega de dinero real. Redondeo cero
 * solo en el fixture; integración con el flujo efectivo de pago queda pendiente. */
export async function pagarNominaConDeduccionParaPruebas865(runner:TransactionRunner,input:DeduccionNominaLaboratorio865){
  const {nominaId,actorId,autorizacionId,requestKey,metodo,fueraDeCaja,netoEsperadoCentavos}=input
  if(![nominaId,actorId,autorizacionId,requestKey].every(valido)||!['EFECTIVO','NEQUI','DAVIPLATA','TRANSFERENCIA'].includes(metodo)||
     typeof fueraDeCaja!=='boolean'||!input.cargos.length||input.cargos.some(c=>!valido(c.cargoId)||!Number.isSafeInteger(c.montoCentavos)||c.montoCentavos<=0||!Number.isSafeInteger(c.saldoEsperadoCentavos)||c.saldoEsperadoCentavos<c.montoCentavos)||
     new Set(input.cargos.map(c=>c.cargoId)).size!==input.cargos.length||!Number.isSafeInteger(netoEsperadoCentavos)||netoEsperadoCentavos<0)
    error('DEDUCCION_865_LIQUIDACION_INVALIDA')
  const cargos=[...input.cargos].sort((a,b)=>a.cargoId.localeCompare(b.cargoId))
  const fingerprint=hash([nominaId,actorId,autorizacionId,requestKey,metodo,fueraDeCaja,netoEsperadoCentavos,cargos])
  const fuenteKey=hash(['DEDUCCION_865','NOMINA',nominaId])
  return runner.$transaction(async tx=>{
    await exigirLab(tx,requestKey)
    const ahora=new Date(),dia=todayStringBogota(),jornada=startOfDayBogota(dia)
    await acquireAdvisoryLockTx(tx,'CIERRE',jornada.toISOString())
    await acquireAdvisoryLockTx(tx,'RECOVERY_SOURCE',fuenteKey)
    // Las obligaciones se serializan en orden global antes de los trabajadores.
    const raices=await tx.fiadoCargoHistorico.findMany({where:{id:{in:cargos.map(x=>x.cargoId)}},select:{id:true,conciliacionId:true,trabajadorId:true,deudaId:true}})
    if(raices.length!==cargos.length)error('DEDUCCION_865_NEXO_INVALIDO')
    for(const root of [...new Set(raices.map(r=>r.conciliacionId))].sort())await acquireAdvisoryLockTx(tx,'OBLIGACION',root)
    for(const worker of [...new Set(raices.map(r=>r.trabajadorId))].sort())await acquireAdvisoryLockTx(tx,'DEUDA_TRABAJADOR',worker)
    const [actor]=await tx.$queryRaw<{rol:string;activo:boolean;username:string}[]>`SELECT rol::text,activo,username FROM "User" WHERE id=${actorId} FOR SHARE`
    if(!actor?.activo||actor.rol!=='ADMIN'||actor.username.trim().toLowerCase()==='system@bambu.local')error('DEDUCCION_865_AUTORIZACION_INVALIDA')
    const previo=await tx.fiadoDeduccionPago.findUnique({where:{requestKey}})
    if(previo){
      if(previo.fingerprint!==fingerprint||previo.fuenteKey!==fuenteKey)error('DEDUCCION_865_CONFLICTO')
      for(const c of cargos)await leerEstadoCargoHistorico865(tx,c.cargoId)
      return {pagoId:previo.id,nominaId,deduped:true}
    }
    if(await tx.fiadoDeduccionPago.findUnique({where:{fuenteKey}}))error('DEDUCCION_865_FUENTE_REUTILIZADA')
    if((await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Nomina" WHERE id=${nominaId} FOR UPDATE`).length!==1)error('DEDUCCION_865_NEXO_INVALIDO')
    const nomina=await tx.nomina.findUniqueOrThrow({where:{id:nominaId},include:{trabajador:true,deduccionesDeudas:true}})
    if(nomina.estado!=='PENDIENTE'||nomina.fechaPago||nomina.pagoRegistradoAt||nomina.trabajador.userId===actorId||
      raices.some(r=>r.trabajadorId!==nomina.trabajadorId))error('DEDUCCION_865_NOMINA_NO_PREPARADA')
    const {aut,deudas}=await cargarAlcanceLaboratorio(tx,autorizacionId,nomina.trabajadorId,cargos)
    const retenido=cargos.reduce((n,c)=>n+c.montoCentavos,0)
    const bruto=cents(Prisma.Decimal.max(0,nomina.totalComisiones.minus(nomina.comisionPagadaCaja)).plus(nomina.salario))
    const ordinarias=nomina.deduccionesDeudas.reduce((sum,d)=>sum+cents(d.monto),0)
    const neto=cents(nomina.total)-retenido
    if(ordinarias!==cents(nomina.descuentoDeudas)||neto!==netoEsperadoCentavos)error('DEDUCCION_865_VERSION_OBSOLETA')
    const plan=proyectarDeduccionPagada865({
      liquidacion:{tipo:'NOMINA',pagoId:nominaId,trabajadorId:nomina.trabajadorId,estado:'PAGADA',fechaPago:ahora,brutoCentavos:bruto,
        otrasDeduccionesCentavos:cents(nomina.totalDescuentos),descuentosDeudaOrdinariaCentavos:ordinarias,deducciones865Centavos:retenido,
        netoAntesRedondeoCentavos:neto,recuperacionYaReconocida:false},
      autorizacion:{id:aut.id,trabajadorId:aut.trabajadorId,porcentaje:aut.porcentaje,registradaAt:aut.createdAt,revocadaAt:aut.revocadaAt},
      deudas,ahora,jornadaAbierta:!await tx.cierreDia.findUnique({where:{fecha:jornada}}),
    })
    const pago=await tx.fiadoDeduccionPago.create({data:{nominaId,autorizacionId,actorId,requestKey,fuenteKey,fingerprint,
      bruto:pesos(bruto),otrasDeducciones:nomina.totalDescuentos,ordinarias:pesos(ordinarias),retenido:pesos(retenido),
      neto:pesos(neto),porcentaje:aut.porcentaje,fechaContable:new Date(dia+'T00:00:00Z'),pagadoAt:ahora,createdAt:ahora}})
    const update=await tx.nomina.updateMany({where:{id:nominaId,estado:'PENDIENTE'},data:{
      estado:'PAGADA',fechaPago:jornada,pagoRegistradoAt:ahora,metodoPago:metodo,pagoFueraDeCaja:fueraDeCaja,
      total:pesos(neto),descuentoDeudas:pesos(ordinarias+retenido),ajusteRedondeo:0}})
    if(update.count!==1)error('DEDUCCION_865_VERSION_OBSOLETA')
    for(const l of plan.cargos){
      const raiz=raices.find(r=>r.id===l.cargoId)!,deduccionId=randomUUID()
      await tx.fiadoDeduccionCargo.create({data:{pagoId:pago.id,cargoId:l.cargoId,deduccionId,monto:pesos(l.montoCentavos),
        saldoAntes:pesos(l.saldoAntes),saldoDespues:pesos(l.saldoDespues)}})
      await tx.deduccionDeuda.create({data:{id:deduccionId,deudaId:raiz.deudaId,nominaId,monto:pesos(l.montoCentavos)}})
      const actual=await tx.deudaTrabajador.updateMany({where:{id:raiz.deudaId,montoPendiente:pesos(l.saldoAntes)},data:{montoPendiente:pesos(l.saldoDespues)}})
      if(actual.count!==1)error('DEDUCCION_865_VERSION_OBSOLETA')
    }
    if(metodo==='EFECTIVO'&&!fueraDeCaja)await tx.gasto.create({data:{nominaId,trabajadorId:nomina.trabajadorId,categoria:'NOMINA',
      descripcion:'QA865 liquidación sintética neta',monto:pesos(neto),fecha:jornada,createdById:actorId}})
    await logAudit({id:'deduccion-fiado865:'+requestKey,entidad:'FiadoDeduccionPago',registroId:pago.id,accion:'CREATE',usuarioId:actorId,
      datos:{operacion:'DEDUCCION_FIADO_865',fuenteKey,fingerprint:plan.fingerprint,nominaId,retenidoCentavos:retenido}},tx)
    for(const c of cargos)await leerEstadoCargoHistorico865(tx,c.cargoId)
    return {pagoId:pago.id,nominaId,deduped:false}
  })
}

async function cargarAlcanceLaboratorio(tx:Prisma.TransactionClient,autorizacionId:string,trabajadorId:string,cargos:DeduccionNominaLaboratorio865['cargos']){
    // En producción la transición no se permite antes de acreditar alcance
    // por fiado; esta referencia de ensayo es explícita y no representa D10.
    if((await tx.$queryRaw<{id:string}[]>`SELECT id FROM "AutorizacionDescuentoDeuda" WHERE id=${autorizacionId} FOR SHARE`).length!==1)
      error('DEDUCCION_865_AUTORIZACION_INVALIDA')
    const aut=await tx.autorizacionDescuentoDeuda.findUniqueOrThrow({where:{id:autorizacionId}})
    let alcance:{tipo?:unknown;cargos?:Array<{cargoId?:unknown;maxCentavos?:unknown}>}={}
    try{alcance=JSON.parse(aut.referencia)}catch{error('DEDUCCION_865_ALCANCE_NO_ACREDITADO')}
    if(alcance.tipo!=='QA865-C2B'||!Array.isArray(alcance.cargos)||new Set(alcance.cargos.map(x=>x.cargoId)).size!==alcance.cargos.length||aut.trabajadorId!==trabajadorId)
      error('DEDUCCION_865_ALCANCE_NO_ACREDITADO')
    const deudas=[]
    for(const c of cargos){
      const p=await leerEstadoCargoHistorico865(tx,c.cargoId)
      if(p.pendiente!==c.saldoEsperadoCentavos)error('DEDUCCION_865_VERSION_OBSOLETA')
      const tope=alcance.cargos!.find(x=>x.cargoId===c.cargoId)?.maxCentavos
      if(typeof tope!=='number'||!Number.isSafeInteger(tope)||tope<=0)throw new Error('DEDUCCION_865_ALCANCE_NO_ACREDITADO')
      const prev=await tx.fiadoDeduccionCargo.aggregate({where:{cargoId:c.cargoId,pago:{autorizacionId}},_sum:{monto:true}})
      const exigible=Math.max(0,Math.min(p.pendiente,tope-cents(prev._sum.monto??new Prisma.Decimal(0))))
      deudas.push({cargoId:c.cargoId,trabajadorId:trabajadorId,pendienteCentavos:p.pendiente,exigibleCentavos:exigible,montoCentavos:c.montoCentavos})
    }
    return {aut,deudas}
}

export interface DeduccionComisionLaboratorio865 extends Omit<DeduccionNominaLaboratorio865,'nominaId'|'fueraDeCaja'> {
  trabajadorId:string
  fechaTrabajo:string
  concepto:'REPARTO'|'PRODUCCION'
  brutoEsperadoCentavos:number
  saldoRedondeoEsperadoCentavos:number
  efectivoEntregadoEsperadoCentavos:number
}

/** Adaptador inactivo de ensayo: usa las fuentes de comisión del flujo #1010
 * y #569; jamás acepta el bruto ni un desglose de comisión como verdad
 * aportada por el usuario. No activa ni recontrata al responsable histórico. */
export async function pagarComisionConDeduccionParaPruebas865(runner:TransactionRunner,input:DeduccionComisionLaboratorio865){
  const {trabajadorId,fechaTrabajo,concepto,actorId,autorizacionId,requestKey,metodo,brutoEsperadoCentavos,netoEsperadoCentavos,saldoRedondeoEsperadoCentavos,efectivoEntregadoEsperadoCentavos}=input
  if(![trabajadorId,actorId,autorizacionId,requestKey].every(valido)||!['REPARTO','PRODUCCION'].includes(concepto)||!['EFECTIVO','NEQUI','DAVIPLATA','TRANSFERENCIA'].includes(metodo)||
     parseDateParam(fechaTrabajo,'')!==fechaTrabajo||!fechaTrabajo||fechaTrabajo>todayStringBogota()||
     ![brutoEsperadoCentavos,netoEsperadoCentavos,efectivoEntregadoEsperadoCentavos].every(n=>Number.isSafeInteger(n)&&n>=0)||!Number.isSafeInteger(saldoRedondeoEsperadoCentavos)||
     !input.cargos.length||input.cargos.some(c=>!valido(c.cargoId)||!Number.isSafeInteger(c.montoCentavos)||c.montoCentavos<=0||!Number.isSafeInteger(c.saldoEsperadoCentavos)||c.saldoEsperadoCentavos<c.montoCentavos)||
     new Set(input.cargos.map(c=>c.cargoId)).size!==input.cargos.length)error('DEDUCCION_865_LIQUIDACION_INVALIDA')
  const cargos=[...input.cargos].sort((a,b)=>a.cargoId.localeCompare(b.cargoId))
  // Identidad estable para el nuevo pago; no se deriva de importes ni de la fecha de ejecución.
  const pagoComisionId='QA865-C2B-'+hash(['COMISION',requestKey])
  const fuenteKey=hash(['DEDUCCION_865','COMISION',pagoComisionId])
  const fingerprint=hash([pagoComisionId,trabajadorId,fechaTrabajo,concepto,actorId,autorizacionId,requestKey,metodo,brutoEsperadoCentavos,netoEsperadoCentavos,saldoRedondeoEsperadoCentavos,efectivoEntregadoEsperadoCentavos,cargos])
  return runner.$transaction(async tx=>{
    await exigirLab(tx,requestKey)
    const ahora=new Date(),dia=todayStringBogota(),jornada=startOfDayBogota(dia),trabajo=startOfDayBogota(fechaTrabajo)
    await acquireAdvisoryLockTx(tx,'CIERRE',jornada.toISOString())
    await acquireAdvisoryLockTx(tx,'RECOVERY_SOURCE',fuenteKey)
    const raices=await tx.fiadoCargoHistorico.findMany({where:{id:{in:cargos.map(x=>x.cargoId)}},select:{id:true,conciliacionId:true,trabajadorId:true,deudaId:true}})
    if(raices.length!==cargos.length||raices.some(r=>r.trabajadorId!==trabajadorId))error('DEDUCCION_865_NEXO_INVALIDO')
    for(const root of [...new Set(raices.map(r=>r.conciliacionId))].sort())await acquireAdvisoryLockTx(tx,'OBLIGACION',root)
    await acquireAdvisoryLockTx(tx,'DEUDA_TRABAJADOR',trabajadorId)
    const [actor]=await tx.$queryRaw<{rol:string;activo:boolean;username:string}[]>`SELECT rol::text,activo,username FROM "User" WHERE id=${actorId} FOR SHARE`
    const worker=await tx.trabajador.findUniqueOrThrow({where:{id:trabajadorId}})
    if(!actor?.activo||actor.rol!=='ADMIN'||actor.username.trim().toLowerCase()==='system@bambu.local'||worker.userId===actorId)
      error('DEDUCCION_865_AUTORIZACION_INVALIDA')
    const previo=await tx.fiadoDeduccionPago.findUnique({where:{requestKey}})
    if(previo){
      if(previo.fingerprint!==fingerprint||previo.fuenteKey!==fuenteKey)error('DEDUCCION_865_CONFLICTO')
      for(const c of cargos)await leerEstadoCargoHistorico865(tx,c.cargoId)
      return {pagoId:previo.id,pagoComisionId,deduped:true}
    }
    if(await tx.fiadoDeduccionPago.findUnique({where:{fuenteKey}})||await tx.pagoComisionRepartidor.findUnique({where:{id:pagoComisionId}}))
      error('DEDUCCION_865_FUENTE_REUTILIZADA')
    if(await nominaQueCubre(tx,trabajadorId,trabajo))error('DEDUCCION_865_NOMINA_CUBRE_COMISION')
    const fin=new Date(+trabajo+86400000)
    const reparto=concepto==='REPARTO'?(await comisionDiaConEstado(tx,fechaTrabajo)).find(f=>f.trabajadorId===trabajadorId):undefined
    const produccion=concepto==='PRODUCCION'?(await comisionSelladoresDia(tx,fechaTrabajo,trabajo,fin)).find(f=>f.trabajadorId===trabajadorId):undefined
    const fila=reparto??produccion
    if(!fila||fila.pendiente<=0||reparto?.revisiones.length||centavosComision(fila.pendiente)!==brutoEsperadoCentavos)
      throw new Error('DEDUCCION_865_COMISION_NO_ACREDITADA')
    const detalle=reparto?evidenciaReparto(reparto):evidenciaProduccion(partesDe(await tx.produccion.findMany({
      where:{AND:[dondeParticipa(trabajadorId),{fecha:{gte:trabajo,lt:fin}}]},orderBy:[{turno:'asc'},{id:'asc'}],select:SELECT_PRODUCCION_REPARTO
    }),trabajadorId).map(parte=>({id:parte.produccionId,turno:parte.turno,comSellTotal:parte.totalCentavos/100,
      items:parte.items.map(i=>({id:i.id,producto:i.producto,producido:i.unidades,comSellador:i.importeCentavos/100}))})))
    const {aut,deudas}=await cargarAlcanceLaboratorio(tx,autorizacionId,trabajadorId,cargos)
    const bruto=centavosComision(fila.pendiente),retenido=cargos.reduce((n,c)=>n+c.montoCentavos,0)
    const ordinarias=await calcularDescuentoDelPago(tx,trabajadorId,bruto,dia)
    const neto=bruto-ordinarias.descuentoCentavos-retenido
    if(neto!==netoEsperadoCentavos)error('DEDUCCION_865_VERSION_OBSOLETA')
    const saldo=await saldoRedondeoTrabajadorCentavos(tx,trabajadorId)
    const entrega=calcularEntregaRedondeo({netoCentavos:neto,saldoAnteriorCentavos:saldo,metodo})
    if(saldo!==saldoRedondeoEsperadoCentavos||entrega.entregadoCentavos!==efectivoEntregadoEsperadoCentavos)
      error('DEDUCCION_865_VERSION_OBSOLETA')
    const plan=proyectarDeduccionPagada865({
      liquidacion:{tipo:'COMISION',pagoId:pagoComisionId,trabajadorId,estado:'PAGADA',fechaPago:ahora,brutoCentavos:bruto,
        otrasDeduccionesCentavos:0,descuentosDeudaOrdinariaCentavos:ordinarias.descuentoCentavos,deducciones865Centavos:retenido,
        netoAntesRedondeoCentavos:neto,recuperacionYaReconocida:false},
      autorizacion:{id:aut.id,trabajadorId:aut.trabajadorId,porcentaje:aut.porcentaje,registradaAt:aut.createdAt,revocadaAt:aut.revocadaAt},
      deudas,ahora,jornadaAbierta:!await tx.cierreDia.findUnique({where:{fecha:jornada}}),
    })
    const evidencia=construirEvidenciaComision({trabajadorId,fechaTrabajo,fechaPagoRealDeclarada:dia,registradoAt:ahora.toISOString(),
      totalCentavos:centavosComision(fila.total),pagadoAntesCentavos:centavosComision(fila.pagado),desembolsoCentavos:bruto},detalle)
    if(!evidencia.desgloseCuadra)error('DEDUCCION_865_COMISION_NO_ACREDITADA')
    const pago=await tx.fiadoDeduccionPago.create({data:{pagoComisionId,autorizacionId,actorId,requestKey,fuenteKey,fingerprint,
      bruto:pesos(bruto),otrasDeducciones:0,ordinarias:pesos(ordinarias.descuentoCentavos),retenido:pesos(retenido),
      neto:pesos(neto),porcentaje:aut.porcentaje,fechaContable:new Date(dia+'T00:00:00Z'),pagadoAt:ahora,createdAt:ahora}})
    await tx.pagoComisionRepartidor.create({data:{id:pagoComisionId,trabajadorId,fecha:trabajo,fechaPagoReal:jornada,concepto,metodo,
      monto:pesos(bruto),descuentoDeuda:pesos(ordinarias.descuentoCentavos+retenido),ajusteRedondeo:pesos(entrega.ajusteCentavos),
      pagadoPorId:actorId,offlineId:requestKey,createdAt:ahora}})
    await tx.pagoComisionEvidencia.create({data:{pagoId:pagoComisionId,datos:evidencia}})
    if(ordinarias.deducciones.length)await aplicarDeducciones(tx,{pagoComisionId},ordinarias.deducciones)
    for(const l of plan.cargos){
      const raiz=raices.find(r=>r.id===l.cargoId)!,deduccionId=randomUUID()
      await tx.fiadoDeduccionCargo.create({data:{pagoId:pago.id,cargoId:l.cargoId,deduccionId,monto:pesos(l.montoCentavos),saldoAntes:pesos(l.saldoAntes),saldoDespues:pesos(l.saldoDespues)}})
      await tx.deduccionDeuda.create({data:{id:deduccionId,deudaId:raiz.deudaId,pagoComisionId,monto:pesos(l.montoCentavos)}})
      const actual=await tx.deudaTrabajador.updateMany({where:{id:raiz.deudaId,montoPendiente:pesos(l.saldoAntes)},data:{montoPendiente:pesos(l.saldoDespues)}})
      if(actual.count!==1)error('DEDUCCION_865_VERSION_OBSOLETA')
    }
    await logAudit({id:'deduccion-fiado865:'+requestKey,entidad:'FiadoDeduccionPago',registroId:pago.id,accion:'CREATE',usuarioId:actorId,
      datos:{operacion:'DEDUCCION_FIADO_865',fuenteKey,fingerprint:plan.fingerprint,pagoComisionId,retenidoCentavos:retenido}},tx)
    await logAudit({entidad:'PagoComisionRepartidor',registroId:pagoComisionId,accion:'CREATE',usuarioId:actorId,
      datos:{trabajadorId,fecha:fechaTrabajo,fechaPagoReal:dia,monto:bruto/100,descuentoDeuda:(ordinarias.descuentoCentavos+retenido)/100,
        ajusteRedondeo:entrega.ajusteCentavos/100,entregado:entrega.entregadoCentavos/100,metodo,concepto,evidenciaVersion:evidencia.version}},tx)
    for(const c of cargos)await leerEstadoCargoHistorico865(tx,c.cargoId)
    return {pagoId:pago.id,pagoComisionId,deduped:false}
  })
}
