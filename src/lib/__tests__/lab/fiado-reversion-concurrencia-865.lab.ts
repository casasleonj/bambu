import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { afterAll, describe, it, expect } from 'vitest'
import { db, evidenciaMonetaria } from '../integration/fiado-c1-fixture'
import { assertC1Lab } from '../integration/fiado-c1-lab-guard'
import { caso, abrirReporte, registrar, acreditarQA, confirmarQA, abrirConfirmacionQA, hash, bytes, sha } from '../integration/fiado-reversion-865-fixture'
import { leerEstadoCargoHistorico865 } from '../../fiado-cargo-historico-865'
const a=new PrismaClient(), b=new PrismaClient()
afterAll(async()=>{await Promise.all([db.$disconnect(),a.$disconnect(),b.$disconnect()])})
const gates=[
 ['FiadoCargoHistorico','chk_865_cargo_historico_inactivo'],
 ['FiadoRecuperacionReporte','chk_865_recuperacion_reporte_inactivo'],
 ['FiadoRecuperacionConfirmada','chk_865_recuperacion_confirmada_inactiva'],
 ['FiadoReversionReporte','chk_865_reversion_reporte_inactivo'],
 ['FiadoReversionConfirmada','chk_865_reversion_confirmada_inactiva'],
] as const
describe('Reversión concurrente sobre recuperación idéntica, copia desechable',()=>{
 it('dos reportes separados no reconstituyen dos veces la misma recuperación',async()=>{
   if(process.env.QA865_C2B_DISPOSABLE!=='1'||process.env.GITHUB_ACTIONS==='true')throw new Error('Copia desechable únicamente')
   await Promise.all([assertC1Lab(db),assertC1Lab(a),assertC1Lab(b)])
   const ident=await db.$queryRaw<{port:string;dir:string}[]>`SELECT current_setting('port') AS port,current_setting('data_directory') AS dir`
   expect(ident[0]).toMatchObject({port:'55469',dir:expect.stringMatching(/\/qa865-c2b\.[A-Za-z0-9]+\/data$/)})
   expect(await db.fiadoCargoHistorico.count()).toBe(0)
   try {
     const x=await db.$transaction(async tx=>{
       const c=await caso(tx)
       await abrirReporte(tx)
       await registrar(tx,c)
       const id=randomUUID(),requestKey=randomUUID(),fuenteId='QA865:REV:'+requestKey,evidencia=bytes(id)
       const other={...c,data:{...c.data,id,requestKey,fuenteId,fuenteKey:hash(['REVERSION_865_FUENTE',fuenteId.toUpperCase()]),fingerprint:hash([id]),evidencia,evidenciaSha256:sha(evidencia)}}
       await tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_reversion_reporte_completo DEFERRED')
       await registrar(tx,other)
       const fa=await acreditarQA(tx,c),fb=await acreditarQA(tx,other)
       await abrirConfirmacionQA(tx)
       return {c,other,fa,fb,antes:await evidenciaMonetaria(tx,c.f)}
     },{timeout:30000})
     // Ambas transacciones entran en la barrera antes de intentar confirmar.
     let release!:()=>void
     const barrera=new Promise<void>(r=>{release=r})
     const pids:number[]=[]
     const competir=(cliente:PrismaClient, reporte:typeof x.c, f:typeof x.fa)=>cliente.$transaction(async tx=>{
       const [p]=await tx.$queryRaw<{pid:number}[]>`SELECT pg_backend_pid() AS pid`
       pids.push(p.pid);if(pids.length===2)release()
       await barrera
       await confirmarQA(tx,reporte,f)
     },{timeout:30000})
     const r=await Promise.allSettled([competir(a,x.c,x.fa),competir(b,x.other,x.fb)])
     expect(new Set(pids).size).toBe(2)
     expect(r.filter(z=>z.status==='fulfilled')).toHaveLength(1)
     const fallo=r.find(z=>z.status==='rejected')
     expect(fallo?.status==='rejected'?String(fallo.reason):'').toMatch(/REVERSION_865_NEXO_INVALIDO|REVERSION_865_MONTO_INSUFICIENTE/)
     expect(await db.fiadoReversionConfirmada.count({where:{reporte:{cargoId:x.c.cargo.cargoId}}})).toBe(1)
     expect(await db.abonoDeuda.count({where:{deudaId:x.c.cargo.deudaId}})).toBe(1)
     await db.$transaction(async tx=>{
       expect(await leerEstadoCargoHistorico865(tx,x.c.cargo.cargoId)).toMatchObject({principal:2300000,pendiente:2300000,recuperado:0})
       expect(await evidenciaMonetaria(tx,x.c.f)).toEqual(x.antes)
     })
   }finally{
     await db.$transaction(async tx=>{for(const [table,check] of gates){
       const n=await tx.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM pg_constraint WHERE conname=${check}`
       if(Number(n[0].n)===0)await tx.$executeRawUnsafe('ALTER TABLE "'+table+'" ADD CONSTRAINT '+check+' CHECK(false) NOT VALID')
     }})
   }
   const cerradas=await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM pg_constraint WHERE conname IN ('chk_865_cargo_historico_inactivo','chk_865_recuperacion_reporte_inactivo','chk_865_recuperacion_confirmada_inactiva','chk_865_deduccion_pago_inactivo','chk_865_deduccion_cargo_inactivo','chk_865_reversion_reporte_inactivo','chk_865_reversion_confirmada_inactiva','chk_865_reasignacion_inactiva','chk_fiado_traslado_inactivo_865') AND pg_get_constraintdef(oid) LIKE 'CHECK (false)%'`
   expect(Number(cerradas[0].n)).toBe(9)
 })
})
