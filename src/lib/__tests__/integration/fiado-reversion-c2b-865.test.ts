import { randomUUID } from 'node:crypto'
import { afterAll,describe,it,expect } from 'vitest'
import { db,laboratorio,evidenciaMonetaria } from './fiado-c1-fixture'
import { leerEstadoCargoHistorico865 } from '../../fiado-cargo-historico-865'
import { reportarRecuperacionParaPruebas865,confirmarRecuperacionParaPruebas865,leerPropuestaRecuperacion865 } from '../../fiado-recuperacion-c2a-865'
import { todayStringBogota,startOfDayBogota } from '../../dates'
import { pagarNominaConDeduccionParaPruebas865 } from '../../fiado-recuperacion-c2b-865'

import { hash, bytes, sha, caso, abrirReporte, registrar, acreditarQA, confirmarQA, abrirConfirmacionQA, type CasoReporte } from './fiado-reversion-865-fixture'

afterAll(()=>db.$disconnect())
describe('#865 C2b-B: reporte sin efecto; confirmación cerrada',()=>{
  it('compuerta impide el reporte aun con recuperación válida',async()=>laboratorio(async tx=>{
    const c=await caso(tx)
    await expect(c.run.$transaction(t=>t.fiadoReversionReporte.create({data:c.data}))).rejects.toThrow('chk_865_reversion_reporte_inactivo')
  }))
  it('reporte con auditoría conserva recuperación, saldo y evidencia monetaria',async()=>laboratorio(async tx=>{
    const c=await caso(tx),antes=await evidenciaMonetaria(tx,c.f)
    await abrirReporte(tx);await registrar(tx,c)
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
    expect(await evidenciaMonetaria(tx,c.f)).toEqual(antes)
    expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
    await expect(c.run.$transaction(t=>t.historial.delete({where:{id:'reporte-reversion865:'+c.data.requestKey}}))).rejects.toThrow('REVERSION_865_INMUTABLE')
    await expect(c.run.$transaction(t=>t.fiadoReversionReporte.update({where:{id:c.data.id},data:{monto:1}}))).rejects.toThrow('REVERSION_865_INMUTABLE')
  }))
  it('sin auditoría y monto superior al original se revierten',async()=>laboratorio(async tx=>{
    const c=await caso(tx);await abrirReporte(tx)
    await expect(c.run.$transaction(async t=>{await t.fiadoReversionReporte.create({data:c.data});await t.$executeRawUnsafe('SET CONSTRAINTS trg_865_reversion_reporte_completo IMMEDIATE')})).rejects.toThrow('REVERSION_865_REPORTE_INCOMPLETO')
    await expect(c.run.$transaction(t=>t.fiadoReversionReporte.create({data:{...c.data,monto:10001}}))).rejects.toThrow('REVERSION_865_MONTO_INSUFICIENTE')
    expect(await tx.fiadoReversionReporte.count({where:{cargoId:c.cargo.cargoId}})).toBe(0)
  }))
  it('fuente y evidencia originales no se pueden presentar como reversión',async()=>laboratorio(async tx=>{
    const c=await caso(tx);await abrirReporte(tx)
    await expect(c.run.$transaction(t=>t.fiadoReversionReporte.create({data:{...c.data,fuenteId:c.original.fuenteId,fuenteKey:hash(['REVERSION_865_FUENTE',c.original.fuenteId.toUpperCase()])}}))).rejects.toThrow('REVERSION_865_FUENTE_REUTILIZADA')
    await expect(c.run.$transaction(t=>t.fiadoReversionReporte.create({data:{...c.data,evidencia:c.original.evidencia,evidenciaSha256:sha(c.original.evidencia)}}))).rejects.toThrow('EVIDENCIA_REUTILIZADA')
    await registrar(tx,c)
    await expect(reportarRecuperacionParaPruebas865(c.run,{...c.original,requestKey:randomUUID(),fuenteId:c.data.fuenteId,evidencia:bytes(randomUUID())})).rejects.toThrow('FUENTE_REUTILIZADA')
  }))
  it('confirmación sigue bloqueada incluso abriendo manualmente su CHECK en rollback',async()=>laboratorio(async tx=>{
    const c=await caso(tx);await abrirReporte(tx);await registrar(tx,c)
    await tx.$executeRawUnsafe('ALTER TABLE "FiadoReversionConfirmada" DROP CONSTRAINT chk_865_reversion_confirmada_inactiva')
    const id=randomUUID(),evidencia=bytes('confirmación '+id),soporteContable=bytes('soporte '+id),fuenteContableId='QA-CONT:'+id
    await expect(c.run.$transaction(t=>t.fiadoReversionConfirmada.create({data:{id,reporteId:c.data.id,actorId:c.f.admin.id,autorizadoPorId:c.f.admin.id,
      autorizacionRef:'QA:'+id.toUpperCase(),fuenteContableId,fuenteContableKey:hash(['REVERSION_865_CONTABLE',fuenteContableId.toUpperCase()]),
      requestKey:id,fingerprint:hash([id]),previewVersion:hash(['preview',id]),evidencia,evidenciaSha256:sha(evidencia),
      soporteContable,soporteContableSha256:sha(soporteContable),monto:10000,saldoAntes:13000,saldoDespues:23000,
      confirmadoAt:new Date(),createdAt:new Date(),fechaContable:new Date(todayStringBogota()+'T00:00:00Z')}}))).rejects.toThrow('REVERSION_865_ACTIVACION_BLOQUEADA')
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
  }))
})

describe('Confirmación de QA explícita en rollback; producto desactivado',()=>{
  it('23.000 → 13.000 → 23.000; evita repetir la baja antigua y permite un nuevo abono',async()=>laboratorio(async tx=>{
    const c=await caso(tx),antes=await evidenciaMonetaria(tx,c.f)
    await abrirReporte(tx);await registrar(tx,c)
    const f=await acreditarQA(tx,c);await abrirConfirmacionQA(tx)
    await confirmarQA(tx,c,f)
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({principal:2300000,pendiente:2300000,recuperado:0})
    expect(await evidenciaMonetaria(tx,c.f)).toEqual(antes)
    expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
    await expect(c.run.$transaction(t=>t.deudaTrabajador.update({where:{id:c.cargo.deudaId},data:{montoPendiente:13000}}))).rejects.toThrow('CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA')
    await expect(c.run.$transaction(t=>t.historial.delete({where:{id:f.fuenteContableId}}))).rejects.toThrow('REVERSION_865_INMUTABLE')
    await expect(c.run.$transaction(t=>t.historial.update({where:{id:f.autorizacionRef},data:{datos:'{}'}}))).rejects.toThrow('REVERSION_865_INMUTABLE')
    const key=randomUUID(),ocurridoAt=new Date().toISOString()
    const req={...c.original,requestKey:key,fuenteId:'QA865:'+key,ocurridoAt,evidencia:bytes(key),montoCentavos:2300000}
    const rep=await reportarRecuperacionParaPruebas865(c.run,req)
    const p=await leerPropuestaRecuperacion865(tx,rep.reporteId)
    await confirmarRecuperacionParaPruebas865(c.run,{reporteId:rep.reporteId,actorId:c.f.admin.id,requestKey:randomUUID(),version:p.version,
      fuente:{fuenteId:req.fuenteId,metodo:req.metodo,montoCentavos:req.montoCentavos,ocurridoAt:req.ocurridoAt,evidencia:bytes('verific '+key)}})
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({principal:2300000,pendiente:0,recuperado:2300000})
    expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(2)
    await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
  }))
  it.each([{sinSaldo:true},{sinAudit:true}])('confirmación incompleta hace rollback %j',async opts=>laboratorio(async tx=>{
    const c=await caso(tx);await abrirReporte(tx);await registrar(tx,c)
    const f=await acreditarQA(tx,c);await abrirConfirmacionQA(tx)
    await expect(c.run.$transaction(t=>confirmarQA(t,c,f,opts))).rejects.toThrow(/REVERSION_865_CONFIRMACION_INCOMPLETA|CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA/)
    expect(await tx.fiadoReversionConfirmada.count({where:{reporteId:c.data.id}})).toBe(0)
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
  }))
  it('soportes acreditados después de confirmar no producen efecto',async()=>laboratorio(async tx=>{
    const c=await caso(tx);await abrirReporte(tx);await registrar(tx,c)
    const f=await acreditarQA(tx,c);await abrirConfirmacionQA(tx)
    await expect(c.run.$transaction(t=>t.fiadoReversionConfirmada.create({data:{...f,confirmadoAt:new Date(+f.confirmadoAt-60_000)}}))).rejects.toThrow('REVERSION_865_ACTIVACION_BLOQUEADA')
    expect(await tx.fiadoReversionConfirmada.count({where:{reporteId:c.data.id}})).toBe(0)
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
  }))
  it('soporte distinto al acreditado no produce efecto',async()=>laboratorio(async tx=>{
    const c=await caso(tx);await abrirReporte(tx);await registrar(tx,c)
    const f=await acreditarQA(tx,c,{soporteIncorrecto:true});await abrirConfirmacionQA(tx)
    await expect(c.run.$transaction(t=>t.fiadoReversionConfirmada.create({data:f}))).rejects.toThrow('REVERSION_865_ACTIVACION_BLOQUEADA')
  }))
})

describe('Reversión de una retención acreditada, no del abono anterior',()=>{
 it('revierte únicamente una línea C2b; conserva nómina y Gasto originales',async()=>laboratorio(async tx=>{
  const c=await caso(tx),trabajadorId=c.f.repA.id,jornada=startOfDayBogota(todayStringBogota())
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoDeduccionPago" DROP CONSTRAINT chk_865_deduccion_pago_inactivo')
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoDeduccionCargo" DROP CONSTRAINT chk_865_deduccion_cargo_inactivo')
  const aut=await tx.autorizacionDescuentoDeuda.create({data:{trabajadorId,porcentaje:40,referencia:JSON.stringify({tipo:'QA865-C2B',cargos:[{cargoId:c.cargo.cargoId,maxCentavos:500000}]}),registradaPorId:c.f.admin.id}})
  const nomina=await tx.nomina.create({data:{trabajadorId,fechaInicio:jornada,fechaFin:jornada,salario:100000,total:100000,estado:'PENDIENTE'}})
  const pago=await pagarNominaConDeduccionParaPruebas865(c.run,{nominaId:nomina.id,actorId:c.f.admin.id,autorizacionId:aut.id,requestKey:'QA865-C2B:'+randomUUID(),
    cargos:[{cargoId:c.cargo.cargoId,montoCentavos:500000,saldoEsperadoCentavos:1300000}],netoEsperadoCentavos:9500000,metodo:'EFECTIVO',fueraDeCaja:false})
  await tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_comprobar_deduccion_pago, trg_865_comprobar_deduccion_cargo IMMEDIATE')
  expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:800000,recuperado:1500000})
  const linea=await tx.fiadoDeduccionCargo.findFirstOrThrow({where:{pagoId:pago.pagoId,cargoId:c.cargo.cargoId}})
  const reporte:CasoReporte={...c,data:{...c.data,recuperacionId:null,deduccionCargoId:linea.id,monto:5000,ocurridoAt:new Date(),createdAt:new Date()}}
  await abrirReporte(tx);await registrar(tx,reporte)
  const antes=await tx.nomina.findUniqueOrThrow({where:{id:nomina.id},include:{gasto:true,deduccionesDeudas:true}})
  const f=await acreditarQA(tx,reporte,{saldoAntes:8000});await abrirConfirmacionQA(tx);await confirmarQA(tx,reporte,f)
  expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
  expect(await tx.nomina.findUniqueOrThrow({where:{id:nomina.id},include:{gasto:true,deduccionesDeudas:true}})).toEqual(antes)
  expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
  expect(await tx.deduccionDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
 }))
 it('autoriza solo admin activo, aun con prueba contable sintética correcta',async()=>laboratorio(async tx=>{
  const c=await caso(tx);await abrirReporte(tx);await registrar(tx,c)
  const f=await acreditarQA(tx,c);await abrirConfirmacionQA(tx)
  await expect(c.run.$transaction(t=>t.fiadoReversionConfirmada.create({data:{...f,actorId:c.f.otro.id}}))).rejects.toThrow('REVERSION_865_NEXO_INVALIDO')
  expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
 }))
})
