import { randomUUID,createHash } from 'node:crypto'
import { afterAll,describe,it,expect } from 'vitest'
import { Prisma } from '@prisma/client'
import { db,laboratorio,ejecutor,fixture,solicitud,abrirSoloTx,evidenciaMonetaria } from './fiado-c1-fixture'
import { executeFiadoHistoricalChargeForTests865,leerEstadoCargoHistorico865 } from '../../fiado-cargo-historico-865'
import { ejecutarRecuperacion865,reportarRecuperacionParaPruebas865,confirmarRecuperacionParaPruebas865,leerPropuestaRecuperacion865 } from '../../fiado-recuperacion-c2a-865'
import { prepararReporteRecuperacion865 } from '../../fiado-recuperacion-c2a-contract-865'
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
    ocurridoAt:new Date().toISOString(),evidencia:bytes('reporte '+key)}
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
      for(const [accion,codigo] of [
        [()=>tx.abonoDeuda.update({where:{id:x.abonoId},data:{monto:1}}),'RECUPERACION_BLOQUEADA'],
        [()=>tx.abonoDeuda.delete({where:{id:x.abonoId}}),'RECUPERACION_BLOQUEADA'],
        [()=>tx.fiadoRecuperacionConfirmada.delete({where:{id:x.confirmacionId}}),'RECUPERACION_865_INMUTABLE'],
        [()=>tx.fiadoRecuperacionReporte.update({where:{id:a.reporteId},data:{monto:1}}),'RECUPERACION_865_INMUTABLE'],
        [()=>tx.deudaTrabajador.update({where:{id:c.cargo.deudaId},data:{descripcion:'cambio no autorizado'}}),'RECUPERACION_BLOQUEADA'],
      ] as const)await expect(c.run.$transaction(async()=>accion())).rejects.toThrow(codigo)
      const siguiente=reporte(c,'NEQUI',100)
      const b=await reportarRecuperacionParaPruebas865(c.run,siguiente)
      const ver=await confirmacion(tx,c,b.reporteId,siguiente)
      const digest=await import('node:crypto').then(n=>n.createHash('sha256').update(ver.fuente.evidencia).digest('hex'))
      await expect(c.run.$transaction(async t=>{
        const ahora=new Date()
        await t.fiadoRecuperacionConfirmada.create({data:{reporteId:b.reporteId,abonoId:randomUUID(),actorId:ver.actorId,
          requestKey:ver.requestKey,fingerprint:'b'.repeat(64),previewVersion:ver.version,evidenciaSha256:digest,evidencia:ver.fuente.evidencia,
          monto:1,saldoAntes:13000,saldoDespues:12999,confirmadoAt:ahora,createdAt:ahora,fechaContable:new Date(todayStringBogota()+'T00:00:00Z')}})
        await t.$executeRawUnsafe('SET CONSTRAINTS trg_865_recuperacion_completa IMMEDIATE')
      })).rejects.toThrow('RECUPERACION_865_INCOMPLETA')
      expect(await tx.fiadoRecuperacionConfirmada.count({where:{reporteId:b.reporteId}})).toBe(0)
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
    })
  })
})

describe('#865 C2a: guardas de base de datos y compatibilidad C1',()=>{
  const digest=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
  async function setupDirecto(tx:Prisma.TransactionClient,c:Caso){
    const r=reporte(c,'EFECTIVO',1000000)
    await abrirC2(tx)
    const a=await reportarRecuperacionParaPruebas865(c.run,r)
    const v=await confirmacion(tx,c,a.reporteId,r)
    const ahora=new Date()
    const evento={id:randomUUID(),reporteId:a.reporteId,abonoId:randomUUID(),actorId:c.f.admin.id,
      requestKey:v.requestKey,fingerprint:'b'.repeat(64),previewVersion:v.version,evidencia:v.fuente.evidencia,
      evidenciaSha256:digest(v.fuente.evidencia),monto:10000,saldoAntes:23000,saldoDespues:13000,
      confirmadoAt:ahora,createdAt:ahora,fechaContable:new Date(todayStringBogota()+'T00:00:00Z')}
    const abono={id:evento.abonoId,deudaId:c.cargo.deudaId,monto:10000,metodo:'EFECTIVO' as const,fecha:ahora,registradoPorId:c.f.admin.id}
    return {r,evento,abono}
  }
  it('reporte SQL sin auditoría no completa ni deja registro',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx); await abrirC2(tx)
      const {evidencia,...entrada}=reporte(c)
      const ahora=new Date()
      const {montoCentavos,ocurridoAt,...r}=prepararReporteRecuperacion865({...entrada,evidenciaSha256:digest(evidencia)},ahora)
      await expect(c.run.$transaction(async t=>{
        await t.fiadoRecuperacionReporte.create({data:{...r,monto:new Prisma.Decimal(montoCentavos).div(100),evidencia,ocurridoAt:new Date(ocurridoAt),createdAt:ahora}})
        await t.$executeRawUnsafe('SET CONSTRAINTS trg_865_reporte_recuperacion_completo IMMEDIATE')
      })).rejects.toThrow('RECUPERACION_865_REPORTE_INCOMPLETO')
      expect(await tx.fiadoRecuperacionReporte.count({where:{cargoId:c.cargo.cargoId}})).toBe(0)
    })
  })
  it('SQL directo: falta auditoría o datos de auditoría incorrectos impide cerrar el evento completo',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx),{evento,abono}=await setupDirecto(tx,c)
      for(const auditoriaIncorrecta of [false,true]){
        await expect(c.run.$transaction(async t=>{
          await t.fiadoRecuperacionConfirmada.create({data:evento})
          await t.abonoDeuda.create({data:abono})
          await t.deudaTrabajador.update({where:{id:abono.deudaId},data:{montoPendiente:evento.saldoDespues}})
          if(auditoriaIncorrecta)await t.historial.create({data:{id:'recuperacion-fiado865:'+evento.requestKey,entidad:'AbonoDeuda',registroId:abono.id,
            usuarioId:evento.actorId,accion:'CREATE',datos:JSON.stringify({operacion:'RECUPERACION_FIADO_865',confirmacionId:'incorrecto'})}})
          await t.$executeRawUnsafe('SET CONSTRAINTS trg_865_recuperacion_completa IMMEDIATE')
        })).rejects.toThrow('RECUPERACION_865_INCOMPLETA')
      }
      expect(await tx.abonoDeuda.count({where:{deudaId:abono.deudaId}})).toBe(0)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({recuperado:0,pendiente:2300000})
    })
  })
  it('SQL directo: efecto exacto, rol, fecha contable y jornada cerrada aun con zona no UTC',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx),{evento,abono}=await setupDirecto(tx,c)
      for(const dato of [{actorId:c.f.otro.id},{monto:9999,saldoDespues:13001}]){
        await expect(c.run.$transaction(t=>t.fiadoRecuperacionConfirmada.create({data:{...evento,...dato}}))).rejects.toThrow('RECUPERACION_865_NEXO_INVALIDO')
      }
      for(const dato of [{monto:9999},{metodo:'NEQUI' as const},{registradoPorId:c.f.otro.id},{fecha:new Date(+abono.fecha+1000)}]){
        await expect(c.run.$transaction(async t=>{
          await t.fiadoRecuperacionConfirmada.create({data:evento})
          await t.abonoDeuda.create({data:{...abono,...dato}})
        })).rejects.toThrow('RECUPERACION_BLOQUEADA')
      }
      for(const conAbono of [false,true]){
        await expect(c.run.$transaction(async t=>{
          await t.fiadoRecuperacionConfirmada.create({data:evento})
          if(conAbono)await t.abonoDeuda.create({data:abono})
          await t.deudaTrabajador.update({where:{id:abono.deudaId},data:{montoPendiente:conAbono?12999:13000}})
        })).rejects.toThrow('RECUPERACION_BLOQUEADA')
      }
      await tx.trabajador.update({where:{id:c.f.repA.id},data:{userId:c.f.admin.id}})
      await expect(c.run.$transaction(t=>t.fiadoRecuperacionConfirmada.create({data:evento}))).rejects.toThrow('NEXO_INVALIDO')
      await tx.trabajador.update({where:{id:c.f.repA.id},data:{userId:null}})
      const anterior=new Date(+evento.confirmadoAt-86400000)
      await expect(c.run.$transaction(t=>t.fiadoRecuperacionConfirmada.create({data:{...evento,
        confirmadoAt:anterior,fechaContable:new Date(anterior.toLocaleDateString('en-CA',{timeZone:'America/Bogota'})+'T00:00:00Z')}})))
        .rejects.toThrow('FECHA_POR_REVISAR')
      await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'America/Bogota'")
      await tx.cierreDia.create({data:{fecha:startOfDayBogota(todayStringBogota()),observacion:'QA cierre local'}})
      await expect(c.run.$transaction(t=>t.fiadoRecuperacionConfirmada.create({data:evento}))).rejects.toThrow('FECHA_POR_REVISAR')
      expect(await tx.abonoDeuda.count({where:{deudaId:abono.deudaId}})).toBe(0)
    })
  })
  it('rechaza evidencia de deducción histórica incompatible aun si ya existiera al llegar a SQL',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx),{evento}=await setupDirecto(tx,c)
      const nomina=await tx.nomina.create({data:{trabajadorId:c.f.repA.id,fechaInicio:new Date('2026-12-03T05:00Z'),fechaFin:new Date('2026-12-04T05:00Z'),total:100}})
      // Fotografía corrupta sintética, nunca accesible por escritor legítimo.
      // DDL y fila sólo dentro de laboratorio rollback; proyección no se activa.
      await tx.$executeRawUnsafe('ALTER TABLE "DeduccionDeuda" DISABLE TRIGGER trg_865_proteger_deuda_historica')
      await tx.deduccionDeuda.create({data:{deudaId:c.cargo.deudaId,nominaId:nomina.id,monto:1}})
      await tx.$executeRawUnsafe('ALTER TABLE "DeduccionDeuda" ENABLE TRIGGER trg_865_proteger_deuda_historica')
      await expect(c.run.$transaction(t=>t.fiadoRecuperacionConfirmada.create({data:evento}))).rejects.toThrow('NEXO_INVALIDO')
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(0)
    })
  })
  it('regresión C1: deuda ordinaria admite abonos/decremento/deducciones y sus cambios; no se pueden mover hacia histórica',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx)
      const ordinaria=await tx.deudaTrabajador.create({data:{trabajadorId:c.f.repA.id,tipo:'PRESTAMO',montoOriginal:500,montoPendiente:500,descripcion:'QA ordinaria'}})
      const abono=await tx.abonoDeuda.create({data:{deudaId:ordinaria.id,monto:10,metodo:'EFECTIVO'}})
      expect(Number((await tx.deudaTrabajador.update({where:{id:ordinaria.id},data:{montoPendiente:490}})).montoPendiente)).toBe(490)
      await expect(c.run.$transaction(t=>t.abonoDeuda.update({where:{id:abono.id},data:{deudaId:c.cargo.deudaId}}))).rejects.toThrow('RECUPERACION_BLOQUEADA')
      expect(Number((await tx.abonoDeuda.update({where:{id:abono.id},data:{monto:20}})).monto)).toBe(20)
      await tx.abonoDeuda.delete({where:{id:abono.id}})
      const nomina=await tx.nomina.create({data:{trabajadorId:c.f.repA.id,fechaInicio:new Date('2026-12-03T05:00Z'),fechaFin:new Date('2026-12-04T05:00Z'),total:100}})
      const deduccion=await tx.deduccionDeuda.create({data:{deudaId:ordinaria.id,nominaId:nomina.id,monto:5}})
      await expect(c.run.$transaction(t=>t.deduccionDeuda.create({data:{deudaId:c.cargo.deudaId,nominaId:nomina.id,monto:5}}))).rejects.toThrow('RECUPERACION_BLOQUEADA')
      await expect(c.run.$transaction(t=>t.deduccionDeuda.update({where:{id:deduccion.id},data:{deudaId:c.cargo.deudaId}}))).rejects.toThrow('RECUPERACION_BLOQUEADA')
      expect(Number((await tx.deduccionDeuda.update({where:{id:deduccion.id},data:{monto:6}})).monto)).toBe(6)
      await tx.deduccionDeuda.delete({where:{id:deduccion.id}})
      await tx.deudaTrabajador.delete({where:{id:ordinaria.id}})
      expect(await tx.deudaTrabajador.count({where:{id:ordinaria.id}})).toBe(0)
    })
  })
  it('tipos de fecha independientes de zona, FK diferida y compuertas cerradas incluso por db push + SQL',async()=>{
    await laboratorio(async tx=>{
      const tipos=await tx.$queryRaw<{tabla:string;tipo:string}[]>`SELECT table_name AS tabla,data_type AS tipo FROM information_schema.columns
        WHERE table_schema='public' AND column_name='fecha' AND table_name IN ('CierreDia','AbonoDeuda') ORDER BY table_name`
      expect(tipos).toEqual([{tabla:'AbonoDeuda',tipo:'timestamp with time zone'},{tabla:'CierreDia',tipo:'timestamp with time zone'}])
      const fk=await tx.$queryRaw<{condeferrable:boolean;condeferred:boolean}[]>`SELECT condeferrable,condeferred FROM pg_constraint
        WHERE conname='FiadoRecuperacionConfirmada_abonoId_fkey' AND conrelid='"FiadoRecuperacionConfirmada"'::regclass`
      expect(fk).toEqual([{condeferrable:true,condeferred:true}])
      const checks=await tx.$queryRaw<{conname:string;expresion:string}[]>`SELECT conname,pg_get_constraintdef(oid) AS expresion FROM pg_constraint
        WHERE conname IN ('chk_865_cargo_historico_inactivo','chk_865_recuperacion_reporte_inactivo','chk_865_recuperacion_confirmada_inactiva') ORDER BY conname`
      expect(checks).toHaveLength(3)
      expect(checks.every(x=>x.expresion.includes('CHECK (false)'))).toBe(true)
    })
  })
  it('dos confirmaciones sucesivas completan el saldo cero sin estado laboral ni deuda residual',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2(tx)
      await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'America/Bogota'")
      for(const monto of [1000000,1300000]){
        const r=reporte(c,'EFECTIVO',monto)
        const a=await reportarRecuperacionParaPruebas865(c.run,r)
        await confirmarRecuperacionParaPruebas865(c.run,await confirmacion(tx,c,a.reporteId,r))
      }
      await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({principal:2300000,pendiente:0,recuperado:2300000})
      expect(await tx.deudaTrabajador.count({where:{id:c.cargo.deudaId,montoPendiente:{gt:0}}})).toBe(0)
      expect(await tx.trabajador.findUniqueOrThrow({where:{id:c.f.repA.id}})).toMatchObject({activo:false})
    })
  })
})
