import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { afterAll,describe,it,expect } from 'vitest'
import { db,fixture,solicitud,ejecutor } from '../integration/fiado-c1-fixture'
import { assertC1Lab } from '../integration/fiado-c1-lab-guard'
import { executeFiadoHistoricalChargeForTests865,leerEstadoCargoHistorico865 } from '../../fiado-cargo-historico-865'
import { pagarNominaConDeduccionParaPruebas865 } from '../../fiado-recuperacion-c2b-865'
import { reportarRecuperacionParaPruebas865,confirmarRecuperacionParaPruebas865,leerPropuestaRecuperacion865 } from '../../fiado-recuperacion-c2a-865'
import { startOfDayBogota,todayStringBogota } from '../../dates'
const a=new PrismaClient(),b=new PrismaClient()
afterAll(async()=>{await Promise.all([a.$disconnect(),b.$disconnect(),db.$disconnect()])})
const bytes=(x:string)=>new Uint8Array(Buffer.from('QA865 '+x))
describe('C2b concurrencia real: laboratorio desechable',()=>{
 it('dos pagos idénticos solo retienen una vez; C2a y C2b simultáneos no recuperan de más',async()=>{
  if(process.env.QA865_C2B_DISPOSABLE!=='1'||process.env.GITHUB_ACTIONS==='true')throw new Error('Copia desechable únicamente')
  await assertC1Lab(a);await assertC1Lab(b);await assertC1Lab(db)
  const ident=await db.$queryRaw<{port:string;dir:string}[]>`SELECT current_setting('port') AS port,current_setting('data_directory') AS dir`
  expect(ident[0]).toMatchObject({port:'55469',dir:expect.stringMatching(/\/qa865-c2b\.[A-Za-z0-9]+\/data$/)})
  const gates=[['FiadoCargoHistorico','chk_865_cargo_historico_inactivo'],['FiadoRecuperacionReporte','chk_865_recuperacion_reporte_inactivo'],
   ['FiadoRecuperacionConfirmada','chk_865_recuperacion_confirmada_inactiva'],['FiadoDeduccionPago','chk_865_deduccion_pago_inactivo'],['FiadoDeduccionCargo','chk_865_deduccion_cargo_inactivo']] as const
  const n=await db.$queryRaw<{n:bigint}[]>`SELECT (SELECT count(*) FROM "FiadoCargoHistorico")+(SELECT count(*) FROM "FiadoRecuperacionReporte")+(SELECT count(*) FROM "FiadoRecuperacionConfirmada")+(SELECT count(*) FROM "FiadoDeduccionPago")+(SELECT count(*) FROM "FiadoDeduccionCargo") AS n`
  expect(Number(n[0].n)).toBe(0)
  await db.$transaction(async tx=>{for(const [table,check] of gates)await tx.$executeRawUnsafe('ALTER TABLE "'+table+'" DROP CONSTRAINT '+check)})
  try{
   const c=await db.$transaction(async tx=>{
     const f=await fixture(tx),cargo=await executeFiadoHistoricalChargeForTests865(ejecutor(tx),await solicitud(tx,f))
     const autorizacion=await tx.autorizacionDescuentoDeuda.create({data:{trabajadorId:f.repA.id,porcentaje:40,referencia:JSON.stringify({tipo:'QA865-C2B',cargos:[{cargoId:cargo.cargoId,maxCentavos:2300000}]}),registradaPorId:f.admin.id}})
     const jornada=startOfDayBogota(todayStringBogota())
     const nomina=await tx.nomina.create({data:{trabajadorId:f.repA.id,fechaInicio:jornada,fechaFin:jornada,salario:100000,total:100000}})
     const anterior=new Date(+jornada-86400000)
     const otra=await tx.nomina.create({data:{trabajadorId:f.repA.id,fechaInicio:anterior,fechaFin:anterior,salario:100000,total:100000}})
     return {f,cargo,autorizacion,nomina,otra}
   })
   const req={nominaId:c.nomina.id,autorizacionId:c.autorizacion.id,actorId:c.f.admin.id,requestKey:'QA865-C2B:'+randomUUID(),
    cargos:[{cargoId:c.cargo.cargoId,montoCentavos:300000,saldoEsperadoCentavos:2300000}],netoEsperadoCentavos:9700000,metodo:'NEQUI' as const,fueraDeCaja:false}
   const mismo=await Promise.all([pagarNominaConDeduccionParaPruebas865(a,req),pagarNominaConDeduccionParaPruebas865(b,req)])
   expect(mismo[0].pagoId).toBe(mismo[1].pagoId);expect(mismo.map(x=>x.deduped).sort()).toEqual([false,true])
   expect(await a.deduccionDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
   expect(await a.$transaction(tx=>leerEstadoCargoHistorico865(tx,c.cargo.cargoId))).toMatchObject({recuperado:300000,pendiente:2000000})
   const key=randomUUID(),ocurridoAt=new Date().toISOString()
   const reporte=await reportarRecuperacionParaPruebas865(a,{cargoId:c.cargo.cargoId,requestKey:key,actorId:c.f.admin.id,fuenteId:'QA865:'+key,montoCentavos:1500000,metodo:'EFECTIVO',ocurridoAt,evidencia:bytes('report '+key)})
   const v=await a.$transaction(tx=>leerPropuestaRecuperacion865(tx,reporte.reporteId))
   const ret={...req,nominaId:c.otra.id,requestKey:'QA865-C2B:'+randomUUID(),cargos:[{cargoId:c.cargo.cargoId,montoCentavos:1500000,saldoEsperadoCentavos:2000000}],netoEsperadoCentavos:8500000,metodo:'EFECTIVO' as const}
   const result=await Promise.allSettled([confirmarRecuperacionParaPruebas865(a,{reporteId:reporte.reporteId,requestKey:randomUUID(),actorId:c.f.admin.id,version:v.version,fuente:{fuenteId:'QA865:'+key,montoCentavos:1500000,metodo:'EFECTIVO',ocurridoAt,evidencia:bytes('confirm '+key)}}),pagarNominaConDeduccionParaPruebas865(b,ret)])
   expect(result.filter(x=>x.status==='fulfilled')).toHaveLength(1)
   expect(result.filter(x=>x.status==='rejected')).toHaveLength(1)
   const fallido=result.find(x=>x.status==='rejected')
   expect(fallido?.status==='rejected'?String(fallido.reason):'').toContain('VERSION_OBSOLETA')
   const [cuantasD,cuantosA]=await Promise.all([a.deduccionDeuda.count({where:{deudaId:c.cargo.deudaId}}),a.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})])
   expect(cuantasD+cuantosA).toBe(2)
   expect(await a.$transaction(tx=>leerEstadoCargoHistorico865(tx,c.cargo.cargoId))).toMatchObject({principal:2300000,recuperado:1800000,pendiente:500000})
  }finally{
   await db.$transaction(async tx=>{for(const [table,check] of gates)await tx.$executeRawUnsafe('ALTER TABLE "'+table+'" ADD CONSTRAINT '+check+' CHECK(false) NOT VALID')})
  }
  const cerradas=await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM pg_constraint WHERE conname IN ('chk_865_cargo_historico_inactivo','chk_865_recuperacion_reporte_inactivo','chk_865_recuperacion_confirmada_inactiva','chk_865_deduccion_pago_inactivo','chk_865_deduccion_cargo_inactivo') AND pg_get_constraintdef(oid) LIKE 'CHECK (false)%'`
  expect(Number(cerradas[0].n)).toBe(5)
 })
})
