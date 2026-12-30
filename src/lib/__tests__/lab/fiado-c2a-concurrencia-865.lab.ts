import {randomUUID} from 'node:crypto'
import {PrismaClient} from '@prisma/client'
import {afterAll,describe,it,expect} from 'vitest'
import {db,fixture,solicitud,ejecutor} from '../integration/fiado-c1-fixture'
import {assertC1Lab} from '../integration/fiado-c1-lab-guard'
import {executeFiadoHistoricalChargeForTests865,leerEstadoCargoHistorico865} from '../../fiado-cargo-historico-865'
import {reportarRecuperacionParaPruebas865,confirmarRecuperacionParaPruebas865,leerPropuestaRecuperacion865} from '../../fiado-recuperacion-c2a-865'
const a=new PrismaClient(),b=new PrismaClient()
afterAll(async()=>{await Promise.all([a.$disconnect(),b.$disconnect(),db.$disconnect()])})
const bytes=(x:string)=>new Uint8Array(Buffer.from('%PDF-QA '+x))
describe('C2a true concurrency: dedicated lab only',()=>{
 it('same request dedup and competing reports do not double-decrease principal',async()=>{
  if(process.env.QA865_C2A_DISPOSABLE!=='1'||process.env.GITHUB_ACTIONS==='true')throw new Error('Se exige copia sintética desechable, nunca CI normal')
  await assertC1Lab(a);await assertC1Lab(b);await assertC1Lab(db)
  const tables=[['FiadoCargoHistorico','chk_865_cargo_historico_inactivo'],['FiadoRecuperacionReporte','chk_865_recuperacion_reporte_inactivo'],['FiadoRecuperacionConfirmada','chk_865_recuperacion_confirmada_inactiva']] as const
  const n=await db.$queryRaw<{n:bigint}[]>`SELECT (SELECT count(*) FROM "FiadoCargoHistorico")+(SELECT count(*) FROM "FiadoRecuperacionReporte")+(SELECT count(*) FROM "FiadoRecuperacionConfirmada") AS n`
  expect(Number(n[0].n)).toBe(0)
  await db.$transaction(async tx=>{
   for(const [table,check] of tables)await tx.$executeRawUnsafe('ALTER TABLE "'+table+'" DROP CONSTRAINT '+check)
  })
  try{
  const c=await db.$transaction(async tx=>{const f=await fixture(tx);return {f,cargo:await executeFiadoHistoricalChargeForTests865(ejecutor(tx),await solicitud(tx,f))}})
  const agregar=async(monto:number)=>{
   const key=randomUUID();const r={cargoId:c.cargo.cargoId,requestKey:key,actorId:c.f.admin.id,montoCentavos:monto,metodo:'EFECTIVO',fuenteId:'QA865:'+key,ocurridoAt:new Date().toISOString(),evidencia:bytes('recibo '+key)}
   const p=await reportarRecuperacionParaPruebas865(a,r)
   const v=await a.$transaction(tx=>leerPropuestaRecuperacion865(tx,p.reporteId))
   return {reporteId:p.reporteId,requestKey:randomUUID(),actorId:r.actorId,version:v.version,fuente:{fuenteId:r.fuenteId,montoCentavos:monto,metodo:r.metodo,ocurridoAt:r.ocurridoAt,evidencia:bytes('verificacion '+key)}}
  }
  const primero=await agregar(300000)
  const mismo=await Promise.all([confirmarRecuperacionParaPruebas865(a,primero),confirmarRecuperacionParaPruebas865(b,primero)])
  expect(mismo[0].abonoId).toBe(mismo[1].abonoId);expect(mismo.map(x=>x.deduped).sort()).toEqual([false,true])
  const q=await agregar(1500000),w=await agregar(1500000)
  const result=await Promise.allSettled([confirmarRecuperacionParaPruebas865(a,q),confirmarRecuperacionParaPruebas865(b,w)])
  expect(result.filter(x=>x.status==='fulfilled')).toHaveLength(1)
  expect(result.filter(x=>x.status==='rejected')).toHaveLength(1)
  const rechazado=result.find(x=>x.status==='rejected')
  expect(rechazado?.status==='rejected'?String(rechazado.reason):'').toContain('VERSION_OBSOLETA')
  expect(await a.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(2)
  expect(await a.$transaction(tx=>leerEstadoCargoHistorico865(tx,c.cargo.cargoId))).toMatchObject({principal:2300000,pendiente:500000,recuperado:1800000})
  }finally{
   await db.$transaction(async tx=>{
    for(const [table,check] of tables)await tx.$executeRawUnsafe('ALTER TABLE "'+table+'" ADD CONSTRAINT '+check+' CHECK(false) NOT VALID')
   })
  }
  const gates=await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM pg_constraint WHERE conname IN ('chk_865_cargo_historico_inactivo','chk_865_recuperacion_reporte_inactivo','chk_865_recuperacion_confirmada_inactiva') AND pg_get_constraintdef(oid) LIKE 'CHECK (false)%'`
  expect(Number(gates[0].n)).toBe(3)
 })
})
