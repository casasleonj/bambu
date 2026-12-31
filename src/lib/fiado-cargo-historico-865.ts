import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { startOfDayBogota } from './dates'
import { evidenciaComisionV1, interpretarEvidenciaComision } from './comision-evidencia'
import { dayInBogota } from './date-helpers'
import { logAudit } from './audit'
import { claveReciboHistorico865, referenciaSoportes865, type Soporte865 } from './fiado-conciliacion-soportes-865'
import { proyectarExpedienteFiado865 } from './fiado-reasignacion-contract'
import { proyectarNetoRecuperaciones865 } from './fiado-reversion-recuperacion-contract-865'
import type { TransactionRunner } from './fiado-traslado-prisma'

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const centavos = (m: Prisma.Decimal) => m.mul(100).toNumber()
const idValido = (x: string, max: number) => typeof x === 'string' && x === x.trim() && x.length > 0 && x.length <= max
const error = (code: string): never => { throw new Error(code) }
const rolesOficina = ['ADMIN', 'ASISTENTE', 'CONTADOR', 'ADMINISTRADOR', 'ADMINISTRATIVO']

export interface CargoHistorico865Request {
  conciliacionId: string
  version: string
  montoCentavos: number
  requestKey: string
  actorId: string
  autorizadoPorId: string
  autorizacionRef: string
  motivo: string
}

async function leerOrigen(tx: Prisma.TransactionClient, id: string) {
  const evento = await tx.fiadoConciliacion.findUniqueOrThrow({ where: { id }, include: {
    caso: { include: { trabajador: { select: { id: true, activo: true, rol: true, userId: true } } } },
    pagoR1: { select: { id: true, recibidoPorId: true, pedidoId: true } },
    facturaDestino: { select: { pedidoId: true } },
    soportes: { orderBy: { tipo: 'asc' } }, cargoHistorico: { select: { id: true } },
  } })
  const { caso, pagoR1 } = evento
  if (evento.cargoHistorico || caso.estado !== 'ABIERTA' || caso.tipo !== 'FALTANTE_CAJA' || !caso.trabajador ||
      caso.trabajadorId !== pagoR1.recibidoPorId || caso.pedidoId !== pagoR1.pedidoId ||
      !caso.montoEstimado?.equals(evento.monto) || caso.hechoEconomicoId || caso.hechoEconomicoTipo ||
      caso.resueltoAt || caso.resueltoPorId || caso.autorizadoPorId ||
      await tx.fiadoTraslado.count({ where: { pedidoId: pagoR1.pedidoId } }) ||
      await tx.deudaTrabajador.count({ where: { pedidoId: pagoR1.pedidoId, tipo: 'FIADO_NO_COBRADO' } }) ||
      evento.monto.lte(0)) throw new Error('CARGO_HISTORICO_865_NEXO_INVALIDO')
  let refs: ReturnType<typeof referenciaSoportes865>
  try { refs = referenciaSoportes865(evento.soportes as Soporte865[]) } catch { throw new Error('CARGO_HISTORICO_865_EVIDENCIA_INVALIDA') }
  const recibo = evento.soportes.find(s => s.tipo === 'RECIBO_R1')
  if (!recibo) throw new Error('CARGO_HISTORICO_865_EVIDENCIA_INVALIDA')
  if (refs.r1 !== evento.evidenciaR1Ref || refs.r2 !== evento.evidenciaIntencionR2Ref ||
      claveReciboHistorico865(caso.trabajador.id, recibo.referencia) !== evento.reciboR1Clave)
    error('CARGO_HISTORICO_865_EVIDENCIA_INVALIDA')
  // B debe haber ejecutado su aplicación neutra, no basta una fila de
  // infraestructura con soportes. No se presume saldo cero actual ni se
  // confunde una corrección posterior legítima con falta de esta evidencia.
  const [auditoria, entradas] = await Promise.all([
    tx.historial.findUnique({ where: { id: 'conciliacion-fiado865:' + evento.requestKey } }),
    tx.receivableEntry.findMany({ where: { offlineId: 'conciliacion865:' + evento.requestKey }, orderBy: { id: 'asc' } }),
  ])
  let datos: Record<string, unknown> = {}
  try { datos = JSON.parse(auditoria?.datos ?? '{}') as Record<string, unknown> } catch { error('CARGO_HISTORICO_865_B_INCOMPLETA') }
  if (!datos || auditoria?.entidad !== 'Pedido' || auditoria.registroId !== pagoR1.pedidoId ||
      auditoria.accion !== 'UPDATE' || auditoria.usuarioId !== evento.actorId ||
      datos.operacion !== 'CONCILIACION_FIADO_865' || datos.conciliacionId !== evento.id ||
      datos.casoId !== caso.id || datos.pagoR1Id !== evento.pagoR1Id || datos.pagoR2Id !== evento.pagoR2Id ||
      datos.autorizadoPorId !== evento.autorizadoPorId || datos.autorizacionRef !== evento.autorizacionRef || datos.version !== evento.previewVersion ||
      datos.ingresoNuevoCentavos !== 0 || entradas.length !== 3) error('CARGO_HISTORICO_865_B_INCOMPLETA')
  for (const [tipo, pedidoId, facturaId] of [
    ['PAGO', pagoR1.pedidoId, evento.facturaOrigenId],
    ['REAPLICACION_SALIDA', pagoR1.pedidoId, evento.facturaOrigenId],
    ['REAPLICACION_ENTRADA', evento.facturaDestino.pedidoId, evento.facturaDestinoId],
  ]) {
    if (entradas.filter(e => e.tipo === tipo && e.pedidoId === pedidoId && e.facturaId === facturaId &&
          e.monto.equals(evento.monto)).length !== 1) error('CARGO_HISTORICO_865_B_INCOMPLETA')
  }
  const monto = centavos(evento.monto)
  if (!Number.isSafeInteger(monto) || monto <= 0) error('CARGO_HISTORICO_865_MONTO_INVALIDO')
  const version = hash([evento.id, evento.fingerprint, monto, evento.pendienteRevisionR1.toString(),
    evento.pendienteRevisionR2.toString(), caso.id, caso.updatedAt.toISOString(), caso.trabajador,
    pagoR1.id, refs.r1, refs.r2, auditoria?.id, entradas.map(e => [e.id, e.tipo, e.monto.toString(), e.pedidoId, e.facturaId])])
  return { evento, trabajador: caso.trabajador, monto, version }
}

/** Solo lectura interna. No presenta soportes ni afirma deuda causada. */
export async function leerPropuestaCargoHistorico865(tx: Prisma.TransactionClient, id: string) {
  const p = await leerOrigen(tx, id)
  return { conciliacionId: p.evento.id, casoId: p.evento.casoId, trabajadorId: p.trabajador.id,
    trabajadorActivo: p.trabajador.activo, montoCentavos: p.monto, version: p.version,
    pendienteRevisionR1Centavos: centavos(p.evento.pendienteRevisionR1),
    pendienteRevisionR2Centavos: centavos(p.evento.pendienteRevisionR2) }
}

/** Sin endpoint ni activación hasta certificar autorización persistida,
 * recuperación C2 y reasignaciones C3. No usar en aplicación. */
export async function executeInternalFiadoHistoricalCharge865(): Promise<never> {
  return error('CARGO_HISTORICO_865_ACTIVACION_BLOQUEADA')
}

/** Exclusivamente pruebas sintéticas en transacción aislada. CHECK DB sigue
 * cerrado: no hay bandera, ni permiso de activación en este comando. */
export function executeFiadoHistoricalChargeForTests865(runner: TransactionRunner, r: CargoHistorico865Request) {
  if (process.env.NODE_ENV !== 'test') error('CARGO_HISTORICO_865_ACTIVACION_BLOQUEADA')
  if (![r.conciliacionId, r.actorId, r.autorizadoPorId].every(x => idValido(x, 160)) ||
      !idValido(r.requestKey, 256) || !idValido(r.autorizacionRef, 512) || !idValido(r.motivo, 4000) ||
      r.motivo.length < 5 || !/^[a-f0-9]{64}$/.test(r.version) ||
      !Number.isSafeInteger(r.montoCentavos) || r.montoCentavos <= 0) error('CARGO_HISTORICO_865_REQUEST_INVALIDO')
  const fingerprint = hash([r.conciliacionId, r.version, r.montoCentavos, r.requestKey, r.actorId,
    r.autorizadoPorId, r.autorizacionRef, r.motivo])
  return runner.$transaction(async tx => {
    // La conciliación y su caso anclan un único principal; bloquear aun
    // si el solicitante usa otro requestKey. No tocar CARTERA ni CIERRE.
    const pre = await tx.fiadoConciliacion.findUniqueOrThrow({ where: { id: r.conciliacionId },
      select: { pagoR1: { select: { pedidoId: true } } } })
    // La raíz B3 es append-only (app_write sólo SELECT/INSERT), no se
    // requiere UPDATE sobre ella. PEDIDO coordina escritores comerciales.
    await acquireAdvisoryLockTx(tx, 'PEDIDO', pre.pagoR1.pedidoId)
    await acquireAdvisoryLockTx(tx, 'OBLIGACION', r.conciliacionId)
    const inicial = await tx.fiadoConciliacion.findUniqueOrThrow({ where: { id: r.conciliacionId }, select: {
      casoId: true, caso: { select: { trabajadorId: true } },
    } })
    if ((await tx.$queryRaw<{id:string}[]>`SELECT id FROM "ResponsibilityCase" WHERE id=${inicial.casoId} FOR UPDATE`).length !== 1)
      error('CARGO_HISTORICO_865_VERSION_OBSOLETA')
    if (!inicial.caso.trabajadorId) throw new Error('CARGO_HISTORICO_865_NEXO_INVALIDO')
    await acquireAdvisoryLockTx(tx, 'DEUDA_TRABAJADOR', inicial.caso.trabajadorId)
    if ((await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Trabajador" WHERE id=${inicial.caso.trabajadorId} FOR SHARE`).length !== 1)
      error('CARGO_HISTORICO_865_VERSION_OBSOLETA')
    const actores = [...new Set([r.actorId, r.autorizadoPorId])].sort()
    if ((await tx.$queryRaw<{id:string}[]>`SELECT id FROM "User" WHERE id IN (${Prisma.join(actores)}) ORDER BY id FOR SHARE`).length !== actores.length)
      error('CARGO_HISTORICO_865_SIN_AUTORIZACION')
    if (await tx.user.count({ where: { id: { in: actores }, activo: true, rol: 'ADMIN' } }) !== actores.length)
      error('CARGO_HISTORICO_865_SIN_AUTORIZACION')
    const previo = await tx.fiadoCargoHistorico.findUnique({ where: { requestKey: r.requestKey } })
    if (previo) {
      if (previo.fingerprint !== fingerprint) error('CARGO_HISTORICO_865_CONFLICTO')
      return { cargoId: previo.id, deudaId: previo.deudaId, montoCentavos: centavos(previo.monto), deduped: true }
    }
    const p = await leerOrigen(tx, r.conciliacionId)
    if (p.version !== r.version || p.monto !== r.montoCentavos ||
        p.trabajador.id !== inicial.caso.trabajadorId) error('CARGO_HISTORICO_865_VERSION_OBSOLETA')
    // El responsable original puede estar inactivo sin ser reactivado.
    // D10 no se reemplaza por una cadena libre de segunda aprobación.
    if (rolesOficina.includes(p.trabajador.rol.toUpperCase()) ||
        actores.includes(p.trabajador.userId ?? '')) error('CARGO_HISTORICO_865_SEGUNDA_APROBACION')
    if (r.autorizacionRef === p.evento.autorizacionRef) error('CARGO_HISTORICO_865_AUTORIZACION_DISTINTA')
    const monto = p.evento.monto
    const deuda = await tx.deudaTrabajador.create({ data: {
      trabajadorId: p.trabajador.id, pedidoId: p.evento.pagoR1.pedidoId, createdById: r.actorId,
      tipo: 'FIADO_NO_COBRADO', montoOriginal: monto, montoPendiente: monto, descripcion: r.motivo,
    } })
    const cargo = await tx.fiadoCargoHistorico.create({ data: {
      conciliacionId: p.evento.id, casoId: p.evento.casoId, deudaId: deuda.id, trabajadorId: p.trabajador.id,
      actorId: r.actorId, autorizadoPorId: r.autorizadoPorId, autorizacionRef: r.autorizacionRef,
      motivo: r.motivo, requestKey: r.requestKey, fingerprint, previewVersion: p.version, monto,
    } })
    const cambio = await tx.responsibilityCase.updateMany({ where: { id: p.evento.casoId, estado: 'ABIERTA',
      hechoEconomicoId: null }, data: {
        estado: 'RESUELTA_CON_CARGO', autorizadoPorId: r.autorizadoPorId, resueltoPorId: r.actorId,
        resueltoAt: cargo.createdAt, hechoEconomicoTipo: 'DEUDA', hechoEconomicoId: deuda.id,
      } })
    if (cambio.count !== 1) error('CARGO_HISTORICO_865_VERSION_OBSOLETA')
    await logAudit({ entidad: 'DeudaTrabajador', registroId: deuda.id, accion: 'CREATE', usuarioId: r.actorId,
      datos: { operacion: 'CARGO_HISTORICO_FIADO_865', casoId: cargo.casoId, conciliacionId: cargo.conciliacionId,
        cargoId: cargo.id, autorizadoPorId: r.autorizadoPorId, autorizacionRef: r.autorizacionRef,
        montoCentavos: p.monto, motivo: r.motivo, ingresoNuevoCentavos: 0 } }, tx)
    return { cargoId: cargo.id, deudaId: deuda.id, montoCentavos: p.monto, deduped: false }
  })
}

/** Misma proyección canónica que el traslado comercial, sin inventar una
 * fila FiadoTraslado ni descontar nuevamente la cuenta del cliente. */
export async function leerEstadoCargoHistorico865(tx: Prisma.TransactionClient, id: string) {
  const c = await tx.fiadoCargoHistorico.findUniqueOrThrow({ where: { id }, include: {
    deuda: { include: { abonos: true, deducciones: true } },
    deduccionesPagadas: { include: { deduccion: true, pago: { include: {
      autorizacion: true, cargos: { include: { deduccion: true, cargo: { select: { deudaId: true, trabajadorId: true } } } },
      nomina: { include: { gasto: true, deduccionesDeudas: true } },
      pagoComision: { include: { evidencia: true, deducciones: true } },
    } } } },
    recuperaciones: { include: { confirmacion: true } },
    reversiones: { where: { confirmacion: { isNot: null } }, include: { confirmacion: true } },
    caso: true, conciliacion: { select: { monto: true, casoId: true, pagoR1: { select: { pedidoId: true } } } },
  } })
  const d = c.deuda
  if (c.caso.estado !== 'RESUELTA_CON_CARGO' || c.caso.hechoEconomicoTipo !== 'DEUDA' ||
      c.caso.hechoEconomicoId !== d.id || c.conciliacion.casoId !== c.casoId ||
      !c.conciliacion.monto.equals(c.monto) || d.trabajadorId !== c.trabajadorId ||
      d.pedidoId !== c.conciliacion.pagoR1.pedidoId || d.tipo !== 'FIADO_NO_COBRADO') error('EXPEDIENTE_865_INCONSISTENTE')
  // C2a: la obligación histórica solo reconoce los abonos con evento
  // inmutable exacto. Los reportes no comprobados no cuentan como dinero.
  const porAbono = new Map(d.abonos.map(a => [a.id,a]))
  let recuperado = 0
  const fuentes=new Set<string>()
  const confirmadas=c.recuperaciones.filter(r=>r.confirmacion)
  const auditorias=await tx.historial.findMany({where:{id:{in:confirmadas.map(r=>'recuperacion-fiado865:'+r.confirmacion!.requestKey)}}})
  for(const r of c.recuperaciones) {
    if(fuentes.has(r.fuenteKey)||createHash('sha256').update(r.evidencia).digest('hex')!==r.evidenciaSha256)
      error('EXPEDIENTE_865_INCONSISTENTE')
    fuentes.add(r.fuenteKey)
    const f=r.confirmacion
    if(!f)continue
    const a=porAbono.get(f.abonoId)
    const audit=auditorias.find(h=>h.id==='recuperacion-fiado865:'+f.requestKey)
    let datos:Record<string,unknown>={}
    try{datos=JSON.parse(audit?.datos??'{}') as Record<string,unknown>}catch{error('EXPEDIENTE_865_INCONSISTENTE')}
    if(!a || !a.monto.equals(f.monto)||!r.monto.equals(f.monto)||a.metodo!==r.metodo||a.registradoPorId!==f.actorId||
       +a.fecha!==+f.confirmadoAt||!f.saldoAntes.minus(f.saldoDespues).equals(f.monto)||
       createHash('sha256').update(f.evidencia).digest('hex')!==f.evidenciaSha256||
       !audit||audit.entidad!=='AbonoDeuda'||audit.registroId!==a.id||audit.usuarioId!==f.actorId||audit.accion!=='CREATE'||
       datos?.operacion!=='RECUPERACION_FIADO_865'||datos.confirmacionId!==f.id||datos.montoCentavos!==centavos(f.monto))
      error('EXPEDIENTE_865_INCONSISTENTE')
    porAbono.delete(f.abonoId)
    recuperado+=centavos(f.monto)
  }
  // C2b: una retención no es un abono ni un ingreso. Solo reconocerla
  // cuando existe la línea acreditada y la liquidación pagada íntegra.
  const porDeduccion = new Map(d.deducciones.map(dd=>[dd.id,dd]))
  for (const l of c.deduccionesPagadas) {
    const p=l.pago, dd=porDeduccion.get(l.deduccionId), a=p.autorizacion
    const origenId=p.nominaId??p.pagoComisionId
    const key=hash(['DEDUCCION_865',p.nominaId?'NOMINA':'COMISION',origenId])
    const audit=await tx.historial.findUnique({where:{id:'deduccion-fiado865:'+p.requestKey}})
    let datos:Record<string,unknown>={}
    try{datos=JSON.parse(audit?.datos??'{}') as Record<string,unknown>}catch{error('EXPEDIENTE_865_INCONSISTENTE')}
    const lineas=p.cargos
    const ids=new Set(lineas.map(x=>x.deduccionId))
    const jornada=startOfDayBogota(p.fechaContable.toISOString().slice(0,10))
    const deducciones=p.nomina?.deduccionesDeudas??p.pagoComision?.deducciones??[]
    const ordinarias=deducciones.filter(x=>!ids.has(x.id)).reduce((n,x)=>n.plus(x.monto),new Prisma.Decimal(0))
    if (!dd || dd.deudaId!==d.id || !dd.monto.equals(l.monto) || dd.nominaId!==p.nominaId || dd.pagoComisionId!==p.pagoComisionId ||
       !l.saldoAntes.minus(l.saldoDespues).equals(l.monto) || !origenId || Boolean(p.nominaId)===Boolean(p.pagoComisionId) ||
       fuentes.has(key)||p.fuenteKey!==key||a.trabajadorId!==d.trabajadorId||a.porcentaje!==p.porcentaje||
       +a.createdAt>+p.pagadoAt||(a.revocadaAt&&+a.revocadaAt<=+p.pagadoAt)||
       !audit||audit.entidad!=='FiadoDeduccionPago'||audit.registroId!==p.id||audit.usuarioId!==p.actorId||audit.accion!=='CREATE'||
       datos.operacion!=='DEDUCCION_FIADO_865'||datos.fuenteKey!==key||
       !p.bruto.minus(p.otrasDeducciones).minus(p.ordinarias).minus(p.retenido).equals(p.neto)||
       p.ordinarias.plus(p.retenido).greaterThan(Prisma.Decimal.max(0,p.bruto.minus(p.otrasDeducciones)).mul(p.porcentaje).div(100).floor())||
       !ordinarias.equals(p.ordinarias)||!lineas.reduce((n,x)=>n.plus(x.monto),new Prisma.Decimal(0)).equals(p.retenido)||
       ids.size!==lineas.length||lineas.some(x=>x.cargo.trabajadorId!==d.trabajadorId||x.deduccion.deudaId!==x.cargo.deudaId||
         x.deduccion.nominaId!==p.nominaId||x.deduccion.pagoComisionId!==p.pagoComisionId||!x.deduccion.monto.equals(x.monto)))
      error('EXPEDIENTE_865_INCONSISTENTE')
    if(p.nomina){
      const n=p.nomina,g=n.gasto
      const caja=n.metodoPago==='EFECTIVO'&&!n.pagoFueraDeCaja
      if(n.estado!=='PAGADA'||n.trabajadorId!==d.trabajadorId||!n.fechaPago||+n.fechaPago!==+jornada||
        !n.pagoRegistradoAt||+n.pagoRegistradoAt!==+p.pagadoAt||!n.total.equals(p.neto)||
        !n.descuentoDeudas.equals(p.ordinarias.plus(p.retenido))||!n.totalDescuentos.equals(p.otrasDeducciones)||
        !Prisma.Decimal.max(0,n.totalComisiones.minus(n.comisionPagadaCaja)).plus(n.salario).equals(p.bruto)||
        (caja?(!g||g.categoria!=='NOMINA'||g.trabajadorId!==n.trabajadorId||+g.fecha!==+jornada||!g.monto.equals(n.total.plus(n.ajusteRedondeo))||g.fueraDeCaja||g.anuladoAt!==null||(g.metodoPago!==null&&g.metodoPago!=='EFECTIVO')||g.embarqueId!==null):!!g))
        error('EXPEDIENTE_865_INCONSISTENTE')
    }else if(p.pagoComision){
      const q=p.pagoComision,e=evidenciaComisionV1.safeParse(q.evidencia?.datos)
      if(q.trabajadorId!==d.trabajadorId||q.pagadoPorId!==p.actorId||!q.fechaPagoReal||+q.fechaPagoReal!==+jornada||+q.createdAt!==+p.pagadoAt||
        !q.monto.equals(p.bruto)||!q.descuentoDeuda.equals(p.ordinarias.plus(p.retenido))||
        !q.monto.minus(q.descuentoDeuda).equals(p.neto)||!e.success||!e.data.desgloseCuadra||
        e.data.trabajadorId!==q.trabajadorId||e.data.desembolsoCentavos!==centavos(p.bruto)||
        interpretarEvidenciaComision(q.evidencia?.datos,{trabajadorId:q.trabajadorId,fechaTrabajo:dayInBogota(q.fecha),concepto:q.concepto,monto:Number(q.monto),registradoAt:q.createdAt.toISOString()}).estado!=='REGISTRADA'||
        e.data.totalCentavos-e.data.pagadoAntesCentavos!==centavos(p.bruto))error('EXPEDIENTE_865_INCONSISTENTE')
    }else error('EXPEDIENTE_865_INCONSISTENTE')
    fuentes.add(key);porDeduccion.delete(l.deduccionId);recuperado+=centavos(l.monto)
  }
  if(porAbono.size||porDeduccion.size||!Number.isSafeInteger(recuperado))error('EXPEDIENTE_865_INCONSISTENTE')
  if(c.reversiones.length){
    // Todavía no existe un escritor de producto ni adaptador de fuente
    // contable real. Únicamente acreditar el fixture de laboratorio.
    if(process.env.NODE_ENV!=='test')error('EXPEDIENTE_865_REVERSION_NO_ACREDITADA')
    const [v]=await tx.$queryRaw<{db:string;usr:string;dir:string;port:string}[]>`SELECT current_database() AS db,current_user AS usr,current_setting('data_directory') AS dir,current_setting('port') AS port`
    const local=v.db==='bambu_qa865_c1'&&v.usr==='qa865c1'&&v.port==='55469'&&/\/qa865-c2b\.[A-Za-z0-9]+\/data$/.test(v.dir)
    const ci=process.env.GITHUB_ACTIONS==='true'&&process.env.CI==='true'&&v.db==='bambu'&&v.usr==='bambu'&&v.port==='5432'&&v.dir.startsWith('/var/lib/postgresql/')
    if(!local&&!ci)error('EXPEDIENTE_865_REVERSION_NO_ACREDITADA')
    const originales=[
      ...confirmadas.map(r=>({tipo:'ABONO_CONFIRMADO' as const,id:r.confirmacion!.id,montoCentavos:centavos(r.confirmacion!.monto)})),
      ...c.deduccionesPagadas.map(l=>({tipo:'DEDUCCION_PAGADA' as const,id:l.id,montoCentavos:centavos(l.monto)})),
    ]
    const ids=c.reversiones.flatMap(r=>[r.confirmacion!.autorizacionRef,r.confirmacion!.fuenteContableId,
      'reporte-reversion865:'+r.requestKey,'confirmacion-reversion865:'+r.confirmacion!.requestKey])
    const h=new Map((await tx.historial.findMany({where:{id:{in:ids}}})).map(x=>[x.id,x]))
    const coincide=(id:string,entidad:string,registroId:string,usuarioId:string,props:Record<string,unknown>)=>{
      const a=h.get(id)
      if(!a||a.entidad!==entidad||a.registroId!==registroId||a.usuarioId!==usuarioId||a.accion!=='CREATE')return false
      try{const datos=JSON.parse(a.datos) as Record<string,unknown>;return Object.entries(props).every(([k,x])=>datos[k]===x)}catch{return false}
    }
    const reversos=c.reversiones.map(r=>{
      const f=r.confirmacion!,monto=centavos(f.monto),originalTipo=r.recuperacionId?'ABONO_CONFIRMADO' as const:'DEDUCCION_PAGADA' as const,
        originalId=r.recuperacionId??r.deduccionCargoId??''
      if(!originalId||Boolean(r.recuperacionId)===Boolean(r.deduccionCargoId)||!r.monto.equals(f.monto)||
        !f.saldoDespues.minus(f.saldoAntes).equals(f.monto)||+f.confirmadoAt<+r.ocurridoAt||
        dayInBogota(r.ocurridoAt)!==f.fechaContable.toISOString().slice(0,10)||
        dayInBogota(f.confirmadoAt)!==f.fechaContable.toISOString().slice(0,10)||
        !/^QA865-REV:[A-Za-z0-9-]+$/.test(f.requestKey)||!/^QA865:REV-CONT:[A-Z0-9-]+$/.test(f.fuenteContableId)||!/^QA865:REV-AUTH:[A-Z0-9-]+$/.test(f.autorizacionRef)||
        hash(['REVERSION_865_FUENTE',r.fuenteId.toUpperCase()])!==r.fuenteKey||hash(['REVERSION_865_CONTABLE',f.fuenteContableId.toUpperCase()])!==f.fuenteContableKey||
        createHash('sha256').update(r.evidencia).digest('hex')!==r.evidenciaSha256||
        createHash('sha256').update(f.evidencia).digest('hex')!==f.evidenciaSha256||
        createHash('sha256').update(f.soporteContable).digest('hex')!==f.soporteContableSha256||
        new Set([r.evidenciaSha256,f.evidenciaSha256,f.soporteContableSha256]).size!==3||
        !coincide('reporte-reversion865:'+r.requestKey,'FiadoReversionReporte',r.id,r.actorId,{operacion:'REPORTE_REVERSION_FIADO_865',fuenteKey:r.fuenteKey})||
        !coincide(f.autorizacionRef,'FiadoReversionAutorizacionQA',r.id,f.autorizadoPorId,{operacion:'QA865_REVERSION_AUTORIZADA',reporteId:r.id,cargoId:c.id,montoCentavos:monto,tipoCorreccion:r.tipoCorreccion,fuenteContableId:f.fuenteContableId})||
        !coincide(f.fuenteContableId,'FiadoReversionFuenteContableQA',r.id,f.autorizadoPorId,{operacion:'QA865_REVERSION_CONTABLE',reporteId:r.id,cargoId:c.id,montoCentavos:monto,tipoCorreccion:r.tipoCorreccion,
          soporteSha256:f.soporteContableSha256,autorizacionRef:f.autorizacionRef,fuenteContableKey:f.fuenteContableKey,fechaContable:f.fechaContable.toISOString().slice(0,10)})||
        +h.get(f.autorizacionRef)!.fecha>+f.confirmadoAt||+h.get(f.fuenteContableId)!.fecha>+f.confirmadoAt||
        !coincide('confirmacion-reversion865:'+f.requestKey,'FiadoReversionConfirmada',f.id,f.actorId,{operacion:'CONFIRMACION_REVERSION_FIADO_865',fuenteContableKey:f.fuenteContableKey,montoCentavos:monto,reporteId:r.id,autorizacionRef:f.autorizacionRef}))
        error('EXPEDIENTE_865_REVERSION_NO_ACREDITADA')
      return {id:f.id,originalTipo,originalId,montoCentavos:monto}
    })
    const neto=proyectarNetoRecuperaciones865(centavos(c.monto),originales,reversos)
    if(neto.brutoCentavos!==recuperado||neto.pendienteCentavos!==centavos(d.montoPendiente))error('EXPEDIENTE_865_INCONSISTENTE')
    recuperado=neto.recuperadoNetoCentavos
  }
  return proyectarExpedienteFiado865({ raizId: d.id, principal: centavos(c.monto), movimientos: [],
    tramos: [{ deudaId: d.id, trabajadorId: d.trabajadorId, original: centavos(d.montoOriginal),
      pendiente: centavos(d.montoPendiente), recuperado }] })
}
