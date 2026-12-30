import { randomUUID, createHash } from 'node:crypto'
import { Prisma, PrismaClient } from '@prisma/client'
import { afterAll, describe, expect, it } from 'vitest'
import { claveReciboHistorico865, prepararSoportes865, referenciaSoportes865 } from '../../fiado-conciliacion-soportes-865'
import { executeFiadoHistoricalChargeForTests865, executeInternalFiadoHistoricalCharge865,
  leerEstadoCargoHistorico865, leerPropuestaCargoHistorico865 } from '../../fiado-cargo-historico-865'
import { assertC1Lab } from './fiado-c1-lab-guard'
import type { TransactionRunner } from '../../fiado-traslado-prisma'

const db = new PrismaClient()
afterAll(() => db.$disconnect())
class Rollback extends Error {}
async function laboratorio(fn: (tx: Prisma.TransactionClient) => Promise<void>) {
  // La prueba jamás debe abrir una base de datos externa ni una app.
  await assertC1Lab(db)
  try { await db.$transaction(async tx => { await fn(tx); throw new Rollback() }, { timeout: 30_000 }) }
  catch (e) { if (!(e instanceof Rollback)) throw e }
}
function ejecutor(tx: Prisma.TransactionClient): TransactionRunner {
  let n = 0
  return { $transaction: async fn => {
    const sp = 'c1_' + n++
    await tx.$executeRawUnsafe('SAVEPOINT ' + sp)
    try { const r = await fn(tx); await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + sp); return r }
    catch (e) { await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT ' + sp); await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + sp); throw e }
  } }
}
async function fixture(tx: Prisma.TransactionClient, options: { sinSoportes?: boolean; oficina?: boolean; sinEfectoB?: boolean } = {}) {
  const key = randomUUID(), fingerprint = createHash('sha256').update(key).digest('hex')
  const admin = await tx.user.create({ data: { username: 'qa-c1-' + key, password: 'NO-LOGIN', rol: 'ADMIN' } })
  const otro = await tx.user.create({ data: { username: 'qa-c1-otro-' + key, password: 'NO-LOGIN', rol: 'ASISTENTE' } })
  const cliente = await tx.cliente.create({ data: { nombre: 'QA C1', telefono: key } })
  const repA = await tx.trabajador.create({ data: { nombre: 'QA receptor original', rol: options.oficina ? 'ADMIN' : 'REPARTIDOR', activo: false } })
  const repB = await tx.trabajador.create({ data: { nombre: 'QA receptor posterior', rol: 'REPARTIDOR' } })
  const a = await tx.pedido.create({ data: { clienteId: cliente.id, total: 23000, totalPagado: 23000, saldo: 0, estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO' } })
  const b = await tx.pedido.create({ data: { clienteId: cliente.id, total: 23000, saldo: 23000, estadoEntrega: 'ENTREGADO' } })
  const fa = await tx.factura.create({ data: { numero: 'QA-C1-A-'+key, clienteId: cliente.id, pedidoId: a.id, subtotal: 23000, total: 23000, montoPagado: 23000, saldo: 0 } })
  const fb = await tx.factura.create({ data: { numero: 'QA-C1-B-'+key, clienteId: cliente.id, pedidoId: b.id, subtotal: 23000, total: 23000, saldo: 23000 } })
  const batch = randomUUID()
  const r2 = await tx.pago.create({ data: { pedidoId: a.id, monto: 23000, metodo: 'EFECTIVO', confirmacion: 'CONFIRMADO', offlineId: batch, recibidoPorId: repB.id } })
  const auditoria = await tx.historial.create({ data: { id: 'cobro-fiado:entrega:'+batch, entidad: 'Pedido', registroId: cliente.id, accion: 'UPDATE', datos: '{}' } })
  const recibida = await tx.entregaEncargado.create({data:{fecha:new Date('2026-12-02T00:00:00Z'), encargadoId:admin.id, registradaPorId:admin.id,total:23000,items:{create:{pagoId:r2.id,monto:23000}}},include:{items:true}})
  const regularizacion = await tx.regularizacion.create({ data: { lote: 'conciliacion865:'+key, motivo: 'QA reconocimiento', autorizadoPorId: admin.id, ejecutadoPorId: admin.id, simulacionHash: fingerprint } })
  const r1 = await tx.pago.create({ data: { pedidoId:a.id, monto:23000, metodo:'EFECTIVO',confirmacion:'CONFIRMADO',ocurridoAt:new Date('2026-12-01T15:00:00Z'),regularizacionId:regularizacion.id,recibidoPorId:repA.id } })
  const caso=await tx.responsibilityCase.create({data:{tipo:'FALTANTE_CAJA',clienteId:cliente.id,trabajadorId:repA.id,pedidoId:a.id,montoEstimado:23000,descripcion:'QA faltante histórico'}})
  const doc=(tipo:string)=>({referencia:tipo+'-'+key,base64:Buffer.from('%PDF-SINTETICO-'+tipo+'-'+key).toString('base64')})
  const soportes=prepararSoportes865({facturaDestinoId:fb.id,pagoR2Id:r2.id,receptorR1Id:repA.id,fechaR1:'2026-12-01T15:00:00-05:00',metodoR1:'EFECTIVO',montoR1Centavos:2301000,reciboR1:doc('R1'),cajaR1:doc('CAJA'),intencionR2:doc('R2'),revisionAdministrativa:true})
  const refs=referenciaSoportes865(soportes)
  const evento=await tx.fiadoConciliacion.create({data:{
    pagoR1Id:r1.id,pagoR2Id:r2.id,facturaOrigenId:fa.id,facturaDestinoId:fb.id,casoId:caso.id,auditoriaR2Id:auditoria.id,
    actorId:admin.id,autorizadoPorId:admin.id,clienteIdEnActo:cliente.id,reciboR1Clave:claveReciboHistorico865(repA.id,doc('R1').referencia),
    evidenciaR1Ref:refs.r1,evidenciaIntencionR2Ref:refs.r2,evidenciaCajaR2Ref:'EntregaEncargadoItem:'+recibida.items[0].id,
    autorizacionRef:'B:'+key,requestKey:key,fingerprint,previewVersion:fingerprint,monto:23000,pendienteRevisionR1:10,fechaRecepcionR2:r2.createdAt
  }})
  if (!options.sinSoportes) await tx.fiadoConciliacionSoporte.createMany({data:soportes.map(s=>({...s,conciliacionId:evento.id}))})
  if (!options.sinEfectoB) {
    // Fotografía sintética de la aplicación B3, con sus tres entradas
    // exactas y auditoría. No es una segunda implementación de producción.
    await tx.pedido.update({where:{id:b.id},data:{saldo:0,totalPagado:23000,estadoPago:'PAGADO'}})
    await tx.factura.update({where:{id:fb.id},data:{saldo:0,montoPagado:23000,estado:'PAGADA'}})
    await tx.receivableEntry.createMany({data:[
      {tipo:'PAGO',pedidoId:a.id,facturaId:fa.id},
      {tipo:'REAPLICACION_SALIDA',pedidoId:a.id,facturaId:fa.id},
      {tipo:'REAPLICACION_ENTRADA',pedidoId:b.id,facturaId:fb.id},
    ].map(x=>({...x,clienteId:cliente.id,offlineId:'conciliacion865:'+key,monto:23000,saldoResultante:0,totalPagadoResultante:23000}))})
    await tx.historial.create({data:{id:'conciliacion-fiado865:'+key,entidad:'Pedido',registroId:a.id,accion:'UPDATE',usuarioId:admin.id,
      datos:JSON.stringify({operacion:'CONCILIACION_FIADO_865',conciliacionId:evento.id,casoId:caso.id,pagoR1Id:r1.id,pagoR2Id:r2.id,
        autorizadoPorId:admin.id,autorizacionRef:evento.autorizacionRef,version:evento.previewVersion,ingresoNuevoCentavos:0})}})
  }
  return { admin, otro, repA, a,b,fa,fb,caso,evento, key }
}
async function solicitud(tx: Prisma.TransactionClient, f: Awaited<ReturnType<typeof fixture>>) {
  const p=await leerPropuestaCargoHistorico865(tx,f.evento.id)
  expect(p).toMatchObject({montoCentavos:2300000,pendienteRevisionR1Centavos:1000,trabajadorActivo:false})
  return {conciliacionId:f.evento.id,version:p.version,montoCentavos:p.montoCentavos,requestKey:randomUUID(),
    actorId:f.admin.id,autorizadoPorId:f.admin.id,autorizacionRef:'C1:'+f.key,motivo:'QA autorización distinta de B'}
}
async function abrirSoloTx(tx: Prisma.TransactionClient) {
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoCargoHistorico" DROP CONSTRAINT chk_865_cargo_historico_inactivo')
}
async function evidenciaMonetaria(tx: Prisma.TransactionClient, f: Awaited<ReturnType<typeof fixture>>) {
  return Promise.all([
    tx.pedido.findMany({where:{id:{in:[f.a.id,f.b.id]}},orderBy:{id:'asc'}}),
    tx.factura.findMany({where:{id:{in:[f.fa.id,f.fb.id]}},orderBy:{id:'asc'}}),
    tx.pago.findMany({where:{pedidoId:{in:[f.a.id,f.b.id]}},orderBy:{id:'asc'}}),
    tx.receivableEntry.count(),tx.abono.count(),tx.cierreDia.count(),tx.gasto.count(),
    tx.pagoComisionRepartidor.count(),tx.embarqueMovimiento.count(),tx.ajusteInventario.count(),tx.nomina.count(),tx.fiadoTraslado.count(),
  ])
}
describe('#865 C1 cargo histórico independiente de traslado comercial',()=>{
  it('comando productivo y CHECK bloquean la escritura; no escapa deuda huérfana',async()=>{
    await expect(executeInternalFiadoHistoricalCharge865()).rejects.toThrow('ACTIVACION_BLOQUEADA')
    await laboratorio(async tx=>{
      const f=await fixture(tx), r=await solicitud(tx,f)
      const antes=await tx.deudaTrabajador.count()
      await expect(executeFiadoHistoricalChargeForTests865(ejecutor(tx),r)).rejects.toThrow('chk_865_cargo_historico_inactivo')
      expect(await tx.deudaTrabajador.count()).toBe(antes)
      expect(await tx.fiadoCargoHistorico.count({where:{conciliacionId:f.evento.id}})).toBe(0)
    })
  })
  it('una deuda del receptor inactivo por el principal probado, caso resuelto e idempotencia; no cambia cliente ni caja',async()=>{
    await laboratorio(async tx=>{
      const f=await fixture(tx), r=await solicitud(tx,f), antes=await evidenciaMonetaria(tx,f)
      await abrirSoloTx(tx)
      const run=ejecutor(tx)
      const x=await executeFiadoHistoricalChargeForTests865(run,r)
      expect(x).toMatchObject({montoCentavos:2300000,deduped:false})
      expect(await executeFiadoHistoricalChargeForTests865(run,r)).toEqual({...x,deduped:true})
      await expect(executeFiadoHistoricalChargeForTests865(run,{...r,motivo:'Otro motivo alterado'})).rejects.toThrow('CONFLICTO')
      await expect(executeFiadoHistoricalChargeForTests865(run,{...r,requestKey:randomUUID()})).rejects.toThrow('NEXO_INVALIDO')
      expect(await leerEstadoCargoHistorico865(tx,x.cargoId)).toMatchObject({principal:2300000,pendiente:2300000,recuperado:0})
      expect(await tx.deudaTrabajador.count({where:{trabajadorId:f.repA.id}})).toBe(1)
      expect(await tx.trabajador.findUniqueOrThrow({where:{id:f.repA.id}})).toMatchObject({activo:false})
      expect(await tx.responsibilityCase.findUniqueOrThrow({where:{id:f.caso.id}})).toMatchObject({estado:'RESUELTA_CON_CARGO',hechoEconomicoTipo:'DEUDA',hechoEconomicoId:x.deudaId})
      expect(await evidenciaMonetaria(tx,f)).toEqual(antes)
      await tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_cargo_historico_completo IMMEDIATE')
      for (const accion of [
        ()=>tx.deudaTrabajador.update({where:{id:x.deudaId},data:{montoPendiente:1}}),
        ()=>tx.abonoDeuda.create({data:{deudaId:x.deudaId,monto:100,metodo:'NEQUI'}}),
        ()=>tx.deudaTrabajador.create({data:{trabajadorId:f.repA.id,pedidoId:f.a.id,tipo:'FIADO_NO_COBRADO',montoOriginal:1,montoPendiente:1,descripcion:'QA doble raíz'}}),
        ()=>tx.fiadoCargoHistorico.delete({where:{id:x.cargoId}}),
        ()=>tx.responsibilityCase.update({where:{id:f.caso.id},data:{estado:'RESUELTA_SIN_CARGO'}}),
      ]) await expect(run.$transaction(async()=>accion())).rejects.toThrow()
      expect(await leerEstadoCargoHistorico865(tx,x.cargoId)).toMatchObject({pendiente:2300000,recuperado:0})
    })
  })
  it('falla cerrado por monto, versión, autorización anterior o actor no ADMIN',async()=>{
    await laboratorio(async tx=>{
      const f=await fixture(tx), r=await solicitud(tx,f), run=ejecutor(tx)
      await abrirSoloTx(tx)
      for (const [cambio,code] of [
        [{montoCentavos:r.montoCentavos+1000},'VERSION_OBSOLETA'],
        [{version:'0'.repeat(64)},'VERSION_OBSOLETA'],
        [{autorizacionRef:f.evento.autorizacionRef},'AUTORIZACION_DISTINTA'],
        [{actorId:f.otro.id},'SIN_AUTORIZACION'],
        [{autorizadoPorId:f.otro.id},'SIN_AUTORIZACION'],
      ] as const) await expect(executeFiadoHistoricalChargeForTests865(run,{...r,...cambio})).rejects.toThrow(code)
      expect(await tx.deudaTrabajador.count({where:{trabajadorId:f.repA.id}})).toBe(0)
      await tx.user.update({where:{id:f.admin.id},data:{activo:false}})
      await expect(executeFiadoHistoricalChargeForTests865(run,r)).rejects.toThrow('SIN_AUTORIZACION')
      expect(await tx.responsibilityCase.findUniqueOrThrow({where:{id:f.caso.id}})).toMatchObject({estado:'ABIERTA'})
    })
  })
  it('una fila B con soportes pero sin aplicación monetaria y auditoría no autoriza cargo',async()=>{
    await laboratorio(async tx=>{
      const f=await fixture(tx,{sinEfectoB:true})
      await expect(leerPropuestaCargoHistorico865(tx,f.evento.id)).rejects.toThrow('CARGO_HISTORICO_865_B_INCOMPLETA')
    })
  })
  it('no concede escritura pública ni actualización o borrado al rol app_write', async()=>{
    const [r]=await db.$queryRaw<Array<{rls:boolean; publica:boolean; write:boolean; mutate:boolean}>>`
      SELECT relrowsecurity AS rls,
        EXISTS(SELECT 1 FROM aclexplode(COALESCE(relacl,acldefault('r',relowner))) WHERE grantee=0) AS publica,
        has_table_privilege('app_write',oid,'INSERT') AS write,
        has_table_privilege('app_write',oid,'UPDATE,DELETE,TRUNCATE') AS mutate
      FROM pg_class WHERE oid='public."FiadoCargoHistorico"'::regclass
    `
    expect(r).toEqual({rls:true,publica:false,write:true,mutate:false})
  })
  it('incluso sin compuerta sintética, la base rechaza un evento directamente fabricado o sin resolución',async()=>{
    await laboratorio(async tx=>{
      const f=await fixture(tx), sin=await fixture(tx,{sinEfectoB:true}), r=await solicitud(tx,f)
      await abrirSoloTx(tx)
      const run=ejecutor(tx)
      const generar=async(g:typeof f)=>tx.deudaTrabajador.create({data:{trabajadorId:g.repA.id,pedidoId:g.a.id,createdById:g.admin.id,tipo:'FIADO_NO_COBRADO',montoOriginal:23000,montoPendiente:23000,descripcion:'Fixture directo'}})
      const d=await generar(sin)
      const base={conciliacionId:sin.evento.id,casoId:sin.caso.id,deudaId:d.id,trabajadorId:sin.repA.id,actorId:sin.admin.id,
        autorizadoPorId:sin.admin.id,autorizacionRef:'C1-directa:'+sin.key,motivo:'Directa sintética',requestKey:randomUUID(),fingerprint:'1'.repeat(64),previewVersion:'2'.repeat(64),monto:23000}
      await expect(run.$transaction(async()=>tx.fiadoCargoHistorico.create({data:base}))).rejects.toThrow('NEXO_INVALIDO')
      const d2=await generar(f)
      await expect(run.$transaction(async()=>{
        await tx.fiadoCargoHistorico.create({data:{...base,conciliacionId:f.evento.id,casoId:f.caso.id,deudaId:d2.id,
          trabajadorId:f.repA.id,actorId:f.admin.id,autorizadoPorId:f.admin.id,autorizacionRef:r.autorizacionRef,requestKey:r.requestKey}})
        await tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_cargo_historico_completo IMMEDIATE')
      })).rejects.toThrow('INCOMPLETO')
      expect(await tx.fiadoCargoHistorico.count({where:{conciliacionId:f.evento.id}})).toBe(0)
    })
  })
  it('no añade cargo cuando ya existe una deuda del mismo pedido',async()=>{
    await laboratorio(async tx=>{
      const f=await fixture(tx), r=await solicitud(tx,f)
      await tx.deudaTrabajador.create({data:{trabajadorId:f.repA.id,pedidoId:f.a.id,tipo:'FIADO_NO_COBRADO',montoOriginal:1000,montoPendiente:1000,descripcion:'QA existente'}})
      await abrirSoloTx(tx)
      await expect(executeFiadoHistoricalChargeForTests865(ejecutor(tx),r)).rejects.toThrow('NEXO_INVALIDO')
      expect(await tx.deudaTrabajador.count({where:{pedidoId:f.a.id}})).toBe(1)
    })
  })
  it('sin soportes acreditados no hay propuesta; oficina requiere segunda aprobación real',async()=>{
    await laboratorio(async tx=>{
      const f=await fixture(tx,{sinSoportes:true})
      await expect(leerPropuestaCargoHistorico865(tx,f.evento.id)).rejects.toThrow('EVIDENCIA_INVALIDA')
      const g=await fixture(tx,{oficina:true}), r=await solicitud(tx,g)
      await abrirSoloTx(tx)
      await expect(executeFiadoHistoricalChargeForTests865(ejecutor(tx),r)).rejects.toThrow('SEGUNDA_APROBACION')
      expect(await tx.deudaTrabajador.count({where:{trabajadorId:g.repA.id}})).toBe(0)
      const h=await fixture(tx)
      await tx.trabajador.update({where:{id:h.repA.id},data:{userId:h.admin.id}})
      const propio=await solicitud(tx,h)
      await expect(executeFiadoHistoricalChargeForTests865(ejecutor(tx),propio)).rejects.toThrow('SEGUNDA_APROBACION')
      expect(await tx.deudaTrabajador.count({where:{trabajadorId:h.repA.id}})).toBe(0)

    })
  })
})
