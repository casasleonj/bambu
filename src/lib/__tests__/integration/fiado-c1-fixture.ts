import { randomUUID, createHash } from 'node:crypto'
import { Prisma, PrismaClient } from '@prisma/client'
import { expect } from 'vitest'
import { claveReciboHistorico865, prepararSoportes865, referenciaSoportes865 } from '../../fiado-conciliacion-soportes-865'
import { leerPropuestaCargoHistorico865 } from '../../fiado-cargo-historico-865'
import { assertC1Lab } from './fiado-c1-lab-guard'
import type { TransactionRunner } from '../../fiado-traslado-prisma'
export const db = new PrismaClient()
class Rollback extends Error {}
export async function laboratorio(fn: (tx: Prisma.TransactionClient) => Promise<void>) {
  // La prueba jamás debe abrir una base de datos externa ni una app.
  await assertC1Lab(db)
  try { await db.$transaction(async tx => { await fn(tx); throw new Rollback() }, { timeout: 30_000 }) }
  catch (e) { if (!(e instanceof Rollback)) throw e }
}
export function ejecutor(tx: Prisma.TransactionClient): TransactionRunner {
  let n = 0
  return { $transaction: async fn => {
    const sp = 'c1_' + n++
    await tx.$executeRawUnsafe('SAVEPOINT ' + sp)
    try { const r = await fn(tx); await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + sp); return r }
    catch (e) { await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT ' + sp); await tx.$executeRawUnsafe('RELEASE SAVEPOINT ' + sp); throw e }
  } }
}
export async function fixture(tx: Prisma.TransactionClient, options: { sinSoportes?: boolean; oficina?: boolean; sinEfectoB?: boolean } = {}) {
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
export async function solicitud(tx: Prisma.TransactionClient, f: Awaited<ReturnType<typeof fixture>>) {
  const p=await leerPropuestaCargoHistorico865(tx,f.evento.id)
  expect(p).toMatchObject({montoCentavos:2300000,pendienteRevisionR1Centavos:1000,trabajadorActivo:false})
  return {conciliacionId:f.evento.id,version:p.version,montoCentavos:p.montoCentavos,requestKey:randomUUID(),
    actorId:f.admin.id,autorizadoPorId:f.admin.id,autorizacionRef:'C1:'+f.key,motivo:'QA autorización distinta de B'}
}
export async function abrirSoloTx(tx: Prisma.TransactionClient) {
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoCargoHistorico" DROP CONSTRAINT chk_865_cargo_historico_inactivo')
}
export async function evidenciaMonetaria(tx: Prisma.TransactionClient, f: Awaited<ReturnType<typeof fixture>>) {
  return Promise.all([
    tx.pedido.findMany({where:{id:{in:[f.a.id,f.b.id]}},orderBy:{id:'asc'}}),
    tx.factura.findMany({where:{id:{in:[f.fa.id,f.fb.id]}},orderBy:{id:'asc'}}),
    tx.pago.findMany({where:{pedidoId:{in:[f.a.id,f.b.id]}},orderBy:{id:'asc'}}),
    tx.receivableEntry.count(),tx.abono.count(),tx.cierreDia.count(),tx.gasto.count(),
    tx.pagoComisionRepartidor.count(),tx.embarqueMovimiento.count(),tx.ajusteInventario.count(),tx.nomina.count(),tx.fiadoTraslado.count(),
  ])
}
