import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { db, laboratorio, ejecutor, fixture, solicitud, abrirSoloTx, evidenciaMonetaria } from './fiado-c1-fixture'
import { executeFiadoHistoricalChargeForTests865, leerEstadoCargoHistorico865 } from '../../fiado-cargo-historico-865'
import { caso, abrirReporte, registrar, acreditarQA, abrirConfirmacionQA, confirmarQA } from './fiado-reversion-865-fixture'
afterAll(() => db.$disconnect())

describe('#865 auditoría histórica de texto: JSON ilegible ajeno y evidencia inválida propia', () => {
  it('una auditoría legítima de texto ajena no bloquea cargo, recuperación y reversión', async () => laboratorio(async tx => {
    const legacy=await tx.historial.create({data:{id:randomUUID(),entidad:'Pedido',registroId:randomUUID(),accion:'UPDATE',datos:'no es json'}})
    const deep=await tx.historial.create({data:{id:randomUUID(),entidad:'Pedido',registroId:randomUUID(),accion:'UPDATE',datos:'['.repeat(100000)+']'.repeat(100000)}})
    // El plan de PostgreSQL puede recorrer Historial antes del join por id.
    await tx.$executeRawUnsafe('SET LOCAL enable_indexscan=off')
    await tx.$executeRawUnsafe('SET LOCAL enable_indexonlyscan=off')
    await tx.$executeRawUnsafe('SET LOCAL enable_bitmapscan=off')
    const c=await caso(tx), antes=await evidenciaMonetaria(tx,c.f)
    await abrirReporte(tx); await registrar(tx,c)
    const prueba=await acreditarQA(tx,c); await abrirConfirmacionQA(tx); await confirmarQA(tx,c,prueba)
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({principal:2300000,pendiente:2300000,recuperado:0})
    expect(await evidenciaMonetaria(tx,c.f)).toEqual(antes)
    expect(await tx.historial.findUniqueOrThrow({where:{id:legacy.id}})).toEqual(legacy)
    expect(await tx.historial.findUniqueOrThrow({where:{id:deep.id}})).toEqual(deep)
    await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
  }))
  it.each([
    ['texto','no es json'],['array','[]'],['objeto sin evidencia','{}'],['overflow','1e999999'],
    ['NUL','{"x":"\\u0000"}'],['anidamiento excesivo','['.repeat(100000)+']'.repeat(100000)],
  ])('si evidencia B objetivo no es válida (%s), guarda DB rechaza cargo directo y conserva saldo', async (_caso, datos) => laboratorio(async tx => {
    const f=await fixture(tx), r=await solicitud(tx,f), antes=await evidenciaMonetaria(tx,f)
    const auditId='conciliacion-fiado865:'+f.key
    await tx.historial.update({where:{id:auditId},data:{datos}})
    await abrirSoloTx(tx)
    const run=ejecutor(tx)
    await expect(run.$transaction(async t=>{
      const d=await t.deudaTrabajador.create({data:{trabajadorId:f.repA.id,pedidoId:f.a.id,createdById:f.admin.id,tipo:'FIADO_NO_COBRADO',montoOriginal:23000,montoPendiente:23000,descripcion:'QA directo'}})
      await t.fiadoCargoHistorico.create({data:{conciliacionId:f.evento.id,casoId:f.caso.id,deudaId:d.id,trabajadorId:f.repA.id,actorId:f.admin.id,autorizadoPorId:f.admin.id,autorizacionRef:r.autorizacionRef,motivo:r.motivo,requestKey:r.requestKey,fingerprint:'1'.repeat(64),previewVersion:r.version,monto:23000}})
    })).rejects.toThrow('CARGO_HISTORICO_865_NEXO_INVALIDO')
    expect(await tx.deudaTrabajador.count({where:{trabajadorId:f.repA.id}})).toBe(0)
    expect(await tx.fiadoCargoHistorico.count({where:{conciliacionId:f.evento.id}})).toBe(0)
    expect(await evidenciaMonetaria(tx,f)).toEqual(antes)
  }))
  it('con plan normal y auditoría ajena ilegible conserva cargo y dinero', async () => laboratorio(async tx => {
    await tx.historial.create({data:{id:randomUUID(),entidad:'Pedido',registroId:randomUUID(),accion:'UPDATE',datos:'no es json'}})
    const f=await fixture(tx),r=await solicitud(tx,f),antes=await evidenciaMonetaria(tx,f)
    await abrirSoloTx(tx)
    const x=await executeFiadoHistoricalChargeForTests865(ejecutor(tx),r)
    expect(x.montoCentavos).toBe(2300000)
    expect(await evidenciaMonetaria(tx,f)).toEqual(antes)
    await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
  }))
  it('auditoría ilegible del reporte de reversión no admite la escritura', async () => laboratorio(async tx=>{
    const c=await caso(tx),antes=await evidenciaMonetaria(tx,c.f)
    await abrirReporte(tx)
    await expect(c.run.$transaction(async t=>{
      await t.fiadoReversionReporte.create({data:c.data})
      await t.historial.create({data:{id:'reporte-reversion865:'+c.data.requestKey,entidad:'FiadoReversionReporte',registroId:c.data.id,accion:'CREATE',usuarioId:c.data.actorId,datos:'no es json'}})
      await t.$executeRawUnsafe('SET CONSTRAINTS trg_865_reversion_reporte_completo IMMEDIATE')
    })).rejects.toThrow('REVERSION_865_REPORTE_INCOMPLETO')
    expect(await tx.fiadoReversionReporte.count({where:{cargoId:c.cargo.cargoId}})).toBe(0)
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
    expect(await evidenciaMonetaria(tx,c.f)).toEqual(antes)
  }))
  it('soporte contable ilegible objetivo bloquea reversión, preserva saldo y dinero', async () => laboratorio(async tx=>{
    const c=await caso(tx),antes=await evidenciaMonetaria(tx,c.f)
    await abrirReporte(tx); await registrar(tx,c)
    const f=await acreditarQA(tx,c)
    await tx.historial.update({where:{id:f.fuenteContableId},data:{datos:'no es json'}})
    await abrirConfirmacionQA(tx)
    await expect(c.run.$transaction(t=>t.fiadoReversionConfirmada.create({data:f}))).rejects.toThrow('REVERSION_865_ACTIVACION_BLOQUEADA')
    expect(await tx.fiadoReversionConfirmada.count({where:{reporteId:c.data.id}})).toBe(0)
    expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({pendiente:1300000,recuperado:1000000})
    expect(await evidenciaMonetaria(tx,c.f)).toEqual(antes)
  }))

})
