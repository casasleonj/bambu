import { randomUUID } from 'node:crypto'
import { afterAll,describe,it,expect } from 'vitest'
import type { Prisma } from '@prisma/client'
import { db,laboratorio,ejecutor,fixture,solicitud,abrirSoloTx,evidenciaMonetaria } from './fiado-c1-fixture'
import { executeFiadoHistoricalChargeForTests865,leerEstadoCargoHistorico865 } from '../../fiado-cargo-historico-865'
import { ejecutarRecuperacion865,reportarRecuperacionParaPruebas865,confirmarRecuperacionParaPruebas865,leerPropuestaRecuperacion865 } from '../../fiado-recuperacion-c2a-865'
import { leerAbonosDeudaDelDia } from '../../abono-deuda-caja'
import { startOfDayBogota,inicioDiaSiguienteBogota,todayStringBogota } from '../../dates'
afterAll(()=>db.$disconnect())

const bytes=(s:string)=>new Uint8Array(Buffer.from('%PDF-sintetico '+s))
async function caso(tx:Prisma.TransactionClient) {
  const f=await fixture(tx),run=ejecutor(tx)
  await abrirSoloTx(tx)
  const cargo=await executeFiadoHistoricalChargeForTests865(run,await solicitud(tx,f))
  return {f,run,cargo}
}
type Caso=Awaited<ReturnType<typeof caso>>
function reporte(c:Caso,metodo='NEQUI',montoCentavos=1_000_000){
  const key=randomUUID()
  return {cargoId:c.cargo.cargoId,actorId:c.f.admin.id,requestKey:key,fuenteId:'QA865:'+key,metodo,montoCentavos,
    ocurridoAt:new Date(Date.now()-1000).toISOString(),evidencia:bytes('reporte '+key)}
}
async function abrirC2(tx:Prisma.TransactionClient){
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoRecuperacionReporte" DROP CONSTRAINT chk_865_recuperacion_reporte_inactivo')
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoRecuperacionConfirmada" DROP CONSTRAINT chk_865_recuperacion_confirmada_inactiva')
}
async function confirmacion(tx:Prisma.TransactionClient,c:Caso,id:string,r:ReturnType<typeof reporte>){
  const propuesta=await leerPropuestaRecuperacion865(tx,id)
  return {reporteId:id,actorId:c.f.admin.id,requestKey:randomUUID(),version:propuesta.version,
    fuente:{fuenteId:r.fuenteId,metodo:r.metodo,montoCentavos:r.montoCentavos,ocurridoAt:r.ocurridoAt,evidencia:bytes('verificacion '+r.requestKey)}}
}
const diaCaja=(tx:Prisma.TransactionClient)=>leerAbonosDeudaDelDia(tx,startOfDayBogota(todayStringBogota()),inicioDiaSiguienteBogota(todayStringBogota()))

describe('#865 C2a, reporte y recuperación de cargo histórico (PostgreSQL sintético)',()=>{
  it('producto y reporte siguen bloqueados; no hay abono ni cambio de saldo',async()=>{
    await expect(ejecutarRecuperacion865()).rejects.toThrow('ACTIVACION_BLOQUEADA')
    await laboratorio(async tx=>{
      const c=await caso(tx)
      await expect(reportarRecuperacionParaPruebas865(c.run,reporte(c))).rejects.toThrow('chk_865_recuperacion_reporte_inactivo')
      expect(await tx.fiadoRecuperacionReporte.count({where:{cargoId:c.cargo.cargoId}})).toBe(0)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:2300000,recuperado:0})
    })
  })
  it.each(['EFECTIVO','NEQUI','DAVIPLATA','TRANSFERENCIA'])('reporte %s no contabiliza; confirmación exacta y replay una sola vez',async metodo=>{
    await laboratorio(async tx=>{
      const c=await caso(tx),r=reporte(c,metodo),antes=await evidenciaMonetaria(tx,c.f),caja=await diaCaja(tx)
      await abrirC2(tx)
      const a=await reportarRecuperacionParaPruebas865(c.run,r)
      expect(await reportarRecuperacionParaPruebas865(c.run,r)).toEqual({...a,deduped:true})
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:2300000,recuperado:0})
      expect(await diaCaja(tx)).toEqual(caja)
      const input=await confirmacion(tx,c,a.reporteId,r)
      const x=await confirmarRecuperacionParaPruebas865(c.run,input)
      expect(await confirmarRecuperacionParaPruebas865(c.run,input)).toEqual({...x,deduped:true})
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({principal:2300000,pendiente:1300000,recuperado:1000000})
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
      expect(await tx.trabajador.findUniqueOrThrow({where:{id:c.f.repA.id}})).toMatchObject({activo:false})
      const despues=await diaCaja(tx)
      expect(despues.efectivo-caja.efectivo).toBe(metodo==='EFECTIVO'?10000:0)
      expect(despues.otrosMedios-caja.otrosMedios).toBe(metodo==='EFECTIVO'?0:10000)
      expect(await evidenciaMonetaria(tx,c.f)).toEqual(antes)
      await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
    })
  })
  it('fuente/evidencia repetida, versión y saldo inválido, otro actor y escrituras directas no cambian saldo',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx),r=reporte(c)
      await abrirC2(tx)
      const a=await reportarRecuperacionParaPruebas865(c.run,r)
      await expect(reportarRecuperacionParaPruebas865(c.run,{...r,requestKey:randomUUID(),metodo:'TRANSFERENCIA'})).rejects.toThrow('FUENTE_REUTILIZADA')
      await expect(reportarRecuperacionParaPruebas865(c.run,{...r,requestKey:randomUUID(),fuenteId:'QA865:'+randomUUID()})).rejects.toThrow('EVIDENCIA_REUTILIZADA')
      const input=await confirmacion(tx,c,a.reporteId,r)
      await expect(confirmarRecuperacionParaPruebas865(c.run,{...input,version:'d'.repeat(64)})).rejects.toThrow('VERSION_OBSOLETA')
      await expect(confirmarRecuperacionParaPruebas865(c.run,{...input,actorId:c.f.otro.id})).rejects.toThrow('SIN_AUTORIZACION')
      await expect(confirmarRecuperacionParaPruebas865(c.run,{...input,fuente:{...input.fuente,montoCentavos:1}})).rejects.toThrow('FUENTE_NO_ACREDITADA')
      const demasiado=reporte(c,'EFECTIVO',2400000)
      const x=await reportarRecuperacionParaPruebas865(c.run,demasiado)
      await expect(confirmarRecuperacionParaPruebas865(c.run,await confirmacion(tx,c,x.reporteId,demasiado))).rejects.toThrow('SALDO_INSUFICIENTE')
      await expect(c.run.$transaction(t=>t.abonoDeuda.create({data:{deudaId:c.cargo.deudaId,monto:100,metodo:'EFECTIVO'}}))).rejects.toThrow('RECUPERACION_BLOQUEADA')
      await expect(c.run.$transaction(t=>t.deudaTrabajador.update({where:{id:c.cargo.deudaId},data:{montoPendiente:1}}))).rejects.toThrow('RECUPERACION_BLOQUEADA')
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:2300000,recuperado:0})
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(0)
    })
  })
  it('confirma solo con CHECK abierta en laboratorio; jornada cerrada y evidencia posterior no se contabilizan',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx),r=reporte(c,'EFECTIVO')
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoRecuperacionReporte" DROP CONSTRAINT chk_865_recuperacion_reporte_inactivo')
      const a=await reportarRecuperacionParaPruebas865(c.run,r),input=await confirmacion(tx,c,a.reporteId,r)
      await expect(confirmarRecuperacionParaPruebas865(c.run,input)).rejects.toThrow('chk_865_recuperacion_confirmada_inactiva')
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoRecuperacionConfirmada" DROP CONSTRAINT chk_865_recuperacion_confirmada_inactiva')
      const old=reporte(c,'EFECTIVO')
      old.ocurridoAt=new Date(Date.now()-86400000).toISOString()
      const b=await reportarRecuperacionParaPruebas865(c.run,old)
      await expect(confirmarRecuperacionParaPruebas865(c.run,await confirmacion(tx,c,b.reporteId,old))).rejects.toThrow('FECHA_POR_REVISAR')
      await tx.cierreDia.create({data:{fecha:startOfDayBogota(todayStringBogota()),observacion:'QA día cerrado'}})
      await expect(confirmarRecuperacionParaPruebas865(c.run,input)).rejects.toThrow('FECHA_POR_REVISAR')
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(0)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:2300000,recuperado:0})
    })
  })
  it('un movimiento confirmado no se edita ni se vuelve a cobrar; un evento sin abono/auditoría no puede completar el commit',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx),r=reporte(c)
      await abrirC2(tx)
      const a=await reportarRecuperacionParaPruebas865(c.run,r)
      const input=await confirmacion(tx,c,a.reporteId,r)
      const x=await confirmarRecuperacionParaPruebas865(c.run,input)
      for(const accion of [
        ()=>tx.abonoDeuda.update({where:{id:x.abonoId},data:{monto:1}}),
        ()=>tx.abonoDeuda.delete({where:{id:x.abonoId}}),
        ()=>tx.fiadoRecuperacionConfirmada.delete({where:{id:x.confirmacionId}}),
        ()=>tx.fiadoRecuperacionReporte.update({where:{id:a.reporteId},data:{monto:1}}),
        ()=>tx.deudaTrabajador.update({where:{id:c.cargo.deudaId},data:{descripcion:'cambio no autorizado'}}),
      ])await expect(c.run.$transaction(async()=>accion())).rejects.toThrow()
      const siguiente=reporte(c,'NEQUI',100)
      const b=await reportarRecuperacionParaPruebas865(c.run,siguiente)
      const ver=await confirmacion(tx,c,b.reporteId,siguiente)
      const digest=await import('node:crypto').then(n=>n.createHash('sha256').update(ver.fuente.evidencia).digest('hex'))
      await expect(c.run.$transaction(async t=>{
        const ahora=new Date()
        await t.fiadoRecuperacionConfirmada.create({data:{reporteId:b.reporteId,abonoId:randomUUID(),actorId:ver.actorId,
          requestKey:ver.requestKey,fingerprint:'b'.repeat(64),previewVersion:ver.version,evidenciaSha256:digest,evidencia:ver.fuente.evidencia,
          monto:1,saldoAntes:13000,saldoDespues:12999,confirmadoAt:ahora,createdAt:ahora,fechaContable:new Date(todayStringBogota()+'T00:00:00Z')}})
        await t.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
      })).rejects.toThrow()
      expect(await tx.fiadoRecuperacionConfirmada.count({where:{reporteId:b.reporteId}})).toBe(0)
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
    })
  })
})
