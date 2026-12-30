import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { executeFiadoHistoricalChargeForTests865, executeInternalFiadoHistoricalCharge865,
  leerEstadoCargoHistorico865, leerPropuestaCargoHistorico865 } from '../../fiado-cargo-historico-865'

import { db,laboratorio,ejecutor,fixture,solicitud,abrirSoloTx,evidenciaMonetaria } from './fiado-c1-fixture'
afterAll(() => db.$disconnect())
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
