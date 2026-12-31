import { randomUUID, createHash } from 'node:crypto'
import { afterAll, describe, it, expect } from 'vitest'
import type { Prisma } from '@prisma/client'
import { db, laboratorio, ejecutor, fixture, solicitud, abrirSoloTx } from './fiado-c1-fixture'
import { executeFiadoHistoricalChargeForTests865, leerEstadoCargoHistorico865 } from '../../fiado-cargo-historico-865'
import { ejecutarDeduccion865,pagarNominaConDeduccionParaPruebas865,pagarComisionConDeduccionParaPruebas865 } from '../../fiado-recuperacion-c2b-865'
import { reportarRecuperacionParaPruebas865,confirmarRecuperacionParaPruebas865,leerPropuestaRecuperacion865 } from '../../fiado-recuperacion-c2a-865'
import { startOfDayBogota, todayStringBogota } from '../../dates'
import { construirEvidenciaComision } from '../../comision-evidencia'

afterAll(()=>db.$disconnect())
const hash=(d:unknown)=>createHash('sha256').update(JSON.stringify(d)).digest('hex')
async function caso(tx:Prisma.TransactionClient) {
  const f=await fixture(tx),run=ejecutor(tx)
  await abrirSoloTx(tx)
  const cargo=await executeFiadoHistoricalChargeForTests865(run,await solicitud(tx,f))
  const trabajadorId=f.repA.id
  // El soporte sintético precede al desembolso; no depender de la precisión
  // distinta del reloj de Node y PostgreSQL ni de su sincronización en CI.
  const [reloj]=await tx.$queryRaw<{ahora:Date;dia:string}[]>`SELECT date_trunc('milliseconds',clock_timestamp()) AS ahora,(clock_timestamp() AT TIME ZONE 'America/Bogota')::date::text AS dia`
  const ahora=reloj.ahora, fechaContable=new Date(reloj.dia+'T00:00:00.000Z'), jornada=startOfDayBogota(reloj.dia)
  const autorizacion=await tx.autorizacionDescuentoDeuda.create({data:{trabajadorId,porcentaje:40,referencia:JSON.stringify({tipo:'QA865-C2B',cargos:[{cargoId:cargo.cargoId,maxCentavos:1_000_000}]}),registradaPorId:f.admin.id,createdAt:new Date(+ahora-60_000)}})
  const nomina=await tx.nomina.create({data:{trabajadorId,fechaInicio:jornada,fechaFin:jornada,salario:100000,total:100000,estado:'PENDIENTE'}})
  const id=randomUUID(), requestKey=randomUUID(), deduccionId=randomUUID()
  const header={id,nominaId:nomina.id,autorizacionId:autorizacion.id,actorId:f.admin.id,requestKey,fuenteKey:hash(['DEDUCCION_865','NOMINA',nomina.id]),fingerprint:hash([id]),bruto:100000,otrasDeducciones:0,ordinarias:0,retenido:10000,neto:90000,porcentaje:40,fechaContable,pagadoAt:ahora,createdAt:ahora}
  const linea={id:randomUUID(),pagoId:id,cargoId:cargo.cargoId,deduccionId,monto:10000,saldoAntes:23000,saldoDespues:13000}
  return {f,run,cargo,autorizacion,nomina,header,linea,jornada,trabajadorId}
}
type Caso=Awaited<ReturnType<typeof caso>>
async function abrirC2b(tx:Prisma.TransactionClient){
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoDeduccionPago" DROP CONSTRAINT chk_865_deduccion_pago_inactivo')
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoDeduccionCargo" DROP CONSTRAINT chk_865_deduccion_cargo_inactivo')
}
const comprobar=async (tx:Prisma.TransactionClient)=>tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_comprobar_deduccion_pago, trg_865_comprobar_deduccion_cargo IMMEDIATE')
async function registrarNomina(tx:Prisma.TransactionClient,c:Caso,opts:{sinGasto?:boolean;sinAudit?:boolean;sinSaldo?:boolean;netoIncorrecto?:boolean}={}){
  await tx.fiadoDeduccionPago.create({data:c.header})
  await tx.nomina.update({where:{id:c.nomina.id},data:{estado:'PAGADA',fechaPago:c.jornada,pagoRegistradoAt:c.header.pagadoAt,metodoPago:'EFECTIVO',total:opts.netoIncorrecto?89000:90000,descuentoDeudas:10000}})
  await tx.fiadoDeduccionCargo.create({data:c.linea})
  await tx.deduccionDeuda.create({data:{id:c.linea.deduccionId,deudaId:c.cargo.deudaId,nominaId:c.nomina.id,monto:c.linea.monto}})
  if(!opts.sinSaldo)await tx.deudaTrabajador.update({where:{id:c.cargo.deudaId},data:{montoPendiente:c.linea.saldoDespues}})
  if(!opts.sinGasto)await tx.gasto.create({data:{nominaId:c.nomina.id,trabajadorId:c.trabajadorId,categoria:'NOMINA',descripcion:'QA neto',monto:90000,fecha:c.jornada}})
  if(!opts.sinAudit)await tx.historial.create({data:{id:'deduccion-fiado865:'+c.header.requestKey,entidad:'FiadoDeduccionPago',registroId:c.header.id,accion:'CREATE',usuarioId:c.header.actorId,datos:JSON.stringify({operacion:'DEDUCCION_FIADO_865',fuenteKey:c.header.fuenteKey})}})
  await comprobar(tx)
}

describe('#865 C2b — guardas SQL en laboratorio rollback, sin activar producto',()=>{
  it('las dos compuertas impiden insertar incluso con caso preparado',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx)
      await expect(c.run.$transaction(t=>t.fiadoDeduccionPago.create({data:c.header}))).rejects.toThrow('chk_865_deduccion_pago_inactivo')
      expect(await tx.fiadoDeduccionPago.count({where:{id:c.header.id}})).toBe(0)
    })
  })
  it('retiene solo al pagar, registra neto y no crea abono ficticio',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx); await abrirC2b(tx)
      await registrarNomina(tx,c)
      expect(await tx.nomina.findUnique({where:{id:c.nomina.id}})).toMatchObject({estado:'PAGADA',total:expect.anything()})
      expect(Number((await tx.deudaTrabajador.findUniqueOrThrow({where:{id:c.cargo.deudaId}})).montoPendiente)).toBe(13000)
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(0)
      expect(Number((await tx.gasto.findUniqueOrThrow({where:{nominaId:c.nomina.id}})).monto)).toBe(90000)
      await expect(c.run.$transaction(t=>t.nomina.update({where:{id:c.nomina.id},data:{estado:'ANULADA'}}))).rejects.toThrow('DEDUCCION_865_REVERSO_REQUERIDO')
      await expect(c.run.$transaction(t=>t.deduccionDeuda.delete({where:{id:c.linea.deduccionId}}))).rejects.toThrow('CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA')
      expect(await tx.fiadoDeduccionCargo.count({where:{pagoId:c.header.id}})).toBe(1)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({principal:2300000,pendiente:1300000,recuperado:1000000})
    })
  })
  it.each([{sinGasto:true},{sinAudit:true},{sinSaldo:true},{netoIncorrecto:true}])('revierte liquidación incompleta %j',async opts=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      await expect(c.run.$transaction(t=>registrarNomina(t,c,opts))).rejects.toThrow(/DEDUCCION_865_(INCOMPLETA|PAGO_NO_ACREDITADO)/)
      expect(await tx.fiadoDeduccionPago.count({where:{id:c.header.id}})).toBe(0)
      expect((await tx.nomina.findUniqueOrThrow({where:{id:c.nomina.id}})).estado).toBe('PENDIENTE')
      expect(Number((await tx.deudaTrabajador.findUniqueOrThrow({where:{id:c.cargo.deudaId}})).montoPendiente)).toBe(23000)
    })
  })
  it('rechaza convertir una nómina previamente pagada en una nueva recuperación',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      await tx.nomina.update({where:{id:c.nomina.id},data:{estado:'PAGADA',fechaPago:c.jornada,pagoRegistradoAt:c.header.pagadoAt,metodoPago:'EFECTIVO'}})
      await expect(c.run.$transaction(t=>t.fiadoDeduccionPago.create({data:c.header}))).rejects.toThrow('DEDUCCION_865_NOMINA_NO_PREPARADA')
    })
  })
  it('adaptador inactivo: fuente sintética exacta, retry y abono C2a posterior sin doble conteo',async()=>{
    await expect(ejecutarDeduccion865()).rejects.toThrow('DEDUCCION_865_ACTIVACION_BLOQUEADA')
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      const req={nominaId:c.nomina.id,actorId:c.f.admin.id,autorizacionId:c.autorizacion.id,requestKey:'QA865-C2B:'+randomUUID(),
       cargos:[{cargoId:c.cargo.cargoId,montoCentavos:1000000,saldoEsperadoCentavos:2300000}],netoEsperadoCentavos:9000000,metodo:'EFECTIVO' as const,fueraDeCaja:false}
      const p=await pagarNominaConDeduccionParaPruebas865(c.run,req)
      await comprobar(tx)
      expect(p.deduped).toBe(false)
      expect(await pagarNominaConDeduccionParaPruebas865(c.run,req)).toEqual({...p,deduped:true})
      await expect(pagarNominaConDeduccionParaPruebas865(c.run,{...req,netoEsperadoCentavos:8999999})).rejects.toThrow('DEDUCCION_865_CONFLICTO')
      expect(await tx.gasto.count({where:{nominaId:c.nomina.id}})).toBe(1)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({recuperado:1000000,pendiente:1300000})
      // Un abono confirmado después de una retención cuenta una sola vez.
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoRecuperacionReporte" DROP CONSTRAINT chk_865_recuperacion_reporte_inactivo')
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoRecuperacionConfirmada" DROP CONSTRAINT chk_865_recuperacion_confirmada_inactiva')
      const key=randomUUID(),ocurridoAt=new Date().toISOString()
      const r=await reportarRecuperacionParaPruebas865(c.run,{cargoId:c.cargo.cargoId,requestKey:key,actorId:c.f.admin.id,
       montoCentavos:500000,metodo:'NEQUI',fuenteId:'QA865:'+key,ocurridoAt,evidencia:new Uint8Array(Buffer.from('QA receipt '+key))})
      const propuesta=await leerPropuestaRecuperacion865(tx,r.reporteId)
      await confirmarRecuperacionParaPruebas865(c.run,{reporteId:r.reporteId,requestKey:randomUUID(),actorId:c.f.admin.id,version:propuesta.version,
       fuente:{fuenteId:'QA865:'+key,montoCentavos:500000,metodo:'NEQUI',ocurridoAt,evidencia:new Uint8Array(Buffer.from('QA verified '+key))}})
      await tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_reporte_recuperacion_completo,trg_865_recuperacion_completa IMMEDIATE')
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({recuperado:1500000,pendiente:800000})
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(1)
      const otra=await tx.nomina.create({data:{trabajadorId:c.trabajadorId,fechaInicio:new Date(+c.jornada-86400000),fechaFin:new Date(+c.jornada-86400000),salario:100000,total:100000,estado:'PENDIENTE'}})
      await expect(pagarNominaConDeduccionParaPruebas865(c.run,{...req,nominaId:otra.id,requestKey:'QA865-C2B:'+randomUUID(),
        cargos:[{cargoId:c.cargo.cargoId,montoCentavos:100000,saldoEsperadoCentavos:800000}],netoEsperadoCentavos:9900000})).rejects.toThrow('DEDUCCION_865_SALDO_INSUFICIENTE')
      expect((await tx.nomina.findUniqueOrThrow({where:{id:otra.id}})).estado).toBe('PENDIENTE')
    })
  })
  it('comisión acreditada con evidencia #1010 reduce saldo y no crea segundo gasto o abono',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      const pagoComisionId=randomUUID(),fechaTrabajo=new Date(+c.jornada-86400000)
      const header={...c.header,nominaId:null,pagoComisionId,fuenteKey:hash(['DEDUCCION_865','COMISION',pagoComisionId]),bruto:50000,neto:40000}
      const detalle={tipo:'PRODUCCION' as const,registros:[{id:'QA-turno',turno:'QA',totalCentavos:5000000,
       items:[{id:'QA-item',producto:'PACA_AGUA',unidades:100,importeCentavos:5000000,tarifaImplicitaCentavos:50000}]}]}
      const evidencia=construirEvidenciaComision({trabajadorId:c.trabajadorId,fechaTrabajo:fechaTrabajo.toLocaleDateString('en-CA',{timeZone:'America/Bogota'}),fechaPagoRealDeclarada:todayStringBogota(),
        registradoAt:header.pagadoAt.toISOString(),totalCentavos:5000000,pagadoAntesCentavos:0,desembolsoCentavos:5000000},detalle)
      const gastos=await tx.gasto.count()
      await tx.fiadoDeduccionPago.create({data:header})
      await tx.pagoComisionRepartidor.create({data:{id:pagoComisionId,trabajadorId:c.trabajadorId,fecha:fechaTrabajo,fechaPagoReal:c.jornada,
        monto:50000,descuentoDeuda:10000,metodo:'EFECTIVO',concepto:'PRODUCCION',pagadoPorId:c.f.admin.id,createdAt:header.pagadoAt}})
      await tx.pagoComisionEvidencia.create({data:{pagoId:pagoComisionId,datos:evidencia}})
      await tx.fiadoDeduccionCargo.create({data:c.linea})
      await tx.deduccionDeuda.create({data:{id:c.linea.deduccionId,deudaId:c.cargo.deudaId,pagoComisionId,monto:10000}})
      await tx.deudaTrabajador.update({where:{id:c.cargo.deudaId},data:{montoPendiente:13000}})
      await tx.historial.create({data:{id:'deduccion-fiado865:'+header.requestKey,entidad:'FiadoDeduccionPago',registroId:header.id,accion:'CREATE',usuarioId:header.actorId,datos:JSON.stringify({operacion:'DEDUCCION_FIADO_865',fuenteKey:header.fuenteKey})}})
      await comprobar(tx)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({recuperado:1000000,pendiente:1300000})
      expect(await tx.gasto.count()).toBe(gastos)
      expect(await tx.abonoDeuda.count({where:{deudaId:c.cargo.deudaId}})).toBe(0)
      await expect(c.run.$transaction(t=>t.pagoComisionRepartidor.update({where:{id:pagoComisionId},data:{descuentoDeuda:0}}))).rejects.toThrow('DEDUCCION_865_REVERSO_REQUERIDO')
    })
  })
  it.each([false,true])('adaptador de comisión por turno sin reactivar extrabajador, ordinaria=%s',async conOrdinaria=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      const trabajo=new Date(+c.jornada-86400000)
      const ordinaria=conOrdinaria?await tx.deudaTrabajador.create({data:{trabajadorId:c.trabajadorId,tipo:'PRESTAMO',montoOriginal:10000,montoPendiente:10000,plazoDias:5,descripcion:'QA plan ordinario'}}):null
      const neto=conOrdinaria?3800000:4000000
      await tx.produccion.create({data:{trabajadorId:c.trabajadorId,fecha:trabajo,turno:'MANANA',comSellTotal:50000,
        items:{create:{producto:'PACA_AGUA',conteoA:100,conteoB:100,producido:100,comSellador:50000}}}})
      const req={trabajadorId:c.trabajadorId,fechaTrabajo:trabajo.toLocaleDateString('en-CA',{timeZone:'America/Bogota'}),concepto:'PRODUCCION' as const,
        actorId:c.f.admin.id,autorizacionId:c.autorizacion.id,requestKey:'QA865-C2B:'+randomUUID(),metodo:'EFECTIVO' as const,
        brutoEsperadoCentavos:5000000,netoEsperadoCentavos:neto,saldoRedondeoEsperadoCentavos:0,efectivoEntregadoEsperadoCentavos:neto,
        cargos:[{cargoId:c.cargo.cargoId,montoCentavos:1000000,saldoEsperadoCentavos:2300000}]}
      const gastos=await tx.gasto.count()
      await expect(pagarComisionConDeduccionParaPruebas865(c.run,{...req,brutoEsperadoCentavos:6000000})).rejects.toThrow('DEDUCCION_865_COMISION_NO_ACREDITADA')
      const p=await pagarComisionConDeduccionParaPruebas865(c.run,req)
      await comprobar(tx)
      expect(p.deduped).toBe(false)
      expect(await pagarComisionConDeduccionParaPruebas865(c.run,req)).toEqual({...p,deduped:true})
      expect((await tx.trabajador.findUniqueOrThrow({where:{id:c.trabajadorId}})).activo).toBe(false)
      expect(await tx.gasto.count()).toBe(gastos)
      expect(await tx.pagoComisionRepartidor.count({where:{trabajadorId:c.trabajadorId}})).toBe(1)
      if(ordinaria){
        const dd=await tx.deduccionDeuda.findFirstOrThrow({where:{pagoComisionId:p.pagoComisionId,deudaId:ordinaria.id}})
        expect(Number(dd.monto)).toBe(2000)
        expect(Number((await tx.deudaTrabajador.findUniqueOrThrow({where:{id:ordinaria.id}})).montoPendiente)).toBe(8000)
        await expect(c.run.$transaction(t=>t.deduccionDeuda.update({where:{id:dd.id},data:{monto:1}}))).rejects.toThrow('DEDUCCION_865_REVERSO_REQUERIDO')
        await expect(c.run.$transaction(t=>t.deduccionDeuda.delete({where:{id:dd.id}}))).rejects.toThrow('DEDUCCION_865_REVERSO_REQUERIDO')
      }
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({recuperado:1000000,pendiente:1300000})
      await expect(pagarComisionConDeduccionParaPruebas865(c.run,{...req,requestKey:'QA865-C2B:'+randomUUID()})).rejects.toThrow('DEDUCCION_865_COMISION_NO_ACREDITADA')
    })
  })
  it.each(['gasto digital posterior','deduccion ordinaria posterior','edicion auditoria','borrado auditoria'] as const)('protege fuente acreditada: %s',async intento=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      const req={nominaId:c.nomina.id,actorId:c.f.admin.id,autorizacionId:c.autorizacion.id,requestKey:'QA865-C2B:'+randomUUID(),
        cargos:[{cargoId:c.cargo.cargoId,montoCentavos:1000000,saldoEsperadoCentavos:2300000}],netoEsperadoCentavos:9000000,metodo:'NEQUI' as const,fueraDeCaja:false}
      await pagarNominaConDeduccionParaPruebas865(c.run,req)
      await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE')
      const ordinaria=await tx.deudaTrabajador.create({data:{trabajadorId:c.trabajadorId,tipo:'PRESTAMO',montoOriginal:5000,montoPendiente:5000,descripcion:'QA ordinaria'}})
      const auditId='deduccion-fiado865:'+req.requestKey
      const hacer=async(t:Prisma.TransactionClient)=>{
        if(intento==='gasto digital posterior')return t.gasto.create({data:{nominaId:c.nomina.id,trabajadorId:c.trabajadorId,categoria:'NOMINA',descripcion:'QA indebido',monto:90000,fecha:c.jornada}})
        if(intento==='deduccion ordinaria posterior')return t.deduccionDeuda.create({data:{nominaId:c.nomina.id,deudaId:ordinaria.id,monto:1000}})
        if(intento==='edicion auditoria')return t.historial.update({where:{id:auditId},data:{datos:'{}'}})
        return t.historial.delete({where:{id:auditId}})
      }
      await expect(c.run.$transaction(hacer)).rejects.toThrow(/DEDUCCION_865_(PAGO_NO_ACREDITADO|INCOMPLETA|REVERSO_REQUERIDO)/)
      expect(await tx.gasto.count({where:{nominaId:c.nomina.id}})).toBe(0)
      expect(await tx.deduccionDeuda.count({where:{nominaId:c.nomina.id}})).toBe(1)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({recuperado:1000000,pendiente:1300000})
    })
  })
  it('no permite corregir aisladamente un egreso de nómina con retención acreditada',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx);await registrarNomina(tx,c)
      const g=await tx.gasto.findUniqueOrThrow({where:{nominaId:c.nomina.id}})
      await expect(c.run.$transaction(t=>t.correccionGasto.create({data:{gastoId:g.id,revision:1,tipo:'AJUSTE',montoAnterior:90000,montoNuevo:0,
        anuladoAnterior:false,anuladoNuevo:true,motivo:'QA ajuste indebido',evidencia:'QA',autorizadoPorId:c.f.admin.id,
        solicitudId:randomUUID(),solicitudHuella:hash(['QA']),versionGasto:0,huellaOriginal:hash(['origen'])}}))).rejects.toThrow('DEDUCCION_865_REVERSO_REQUERIDO')
      expect(await tx.correccionGasto.count({where:{gastoId:g.id}})).toBe(0)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({recuperado:1000000,pendiente:1300000})
    })
  })
  it('nómina con otros descuentos y ordinarias: límite sobre disponible, no bruto original',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      const d=await tx.deudaTrabajador.create({data:{trabajadorId:c.trabajadorId,tipo:'PRESTAMO',montoOriginal:20000,montoPendiente:10000,descripcion:'QA ordinaria ya liquidada'}})
      await tx.nomina.update({where:{id:c.nomina.id},data:{totalDescuentos:50000,descuentoDeudas:10000,total:40000}})
      await tx.deduccionDeuda.create({data:{nominaId:c.nomina.id,deudaId:d.id,monto:10000}})
      // 100k−50k disponibles; autorización 40% de 50k =20k,
      // ordinarias 10k más fiado 15k incumple aun por SQL directo.
      await expect(c.run.$transaction(t=>t.fiadoDeduccionPago.create({data:{...c.header,otrasDeducciones:50000,ordinarias:10000,retenido:15000,neto:25000}}))).rejects.toThrow('chk_865_deduccion_pago_tope_disponible')
      const req={nominaId:c.nomina.id,actorId:c.f.admin.id,autorizacionId:c.autorizacion.id,requestKey:'QA865-C2B:'+randomUUID(),
        cargos:[{cargoId:c.cargo.cargoId,montoCentavos:1000000,saldoEsperadoCentavos:2300000}],netoEsperadoCentavos:3000000,metodo:'EFECTIVO' as const,fueraDeCaja:false}
      await pagarNominaConDeduccionParaPruebas865(c.run,req);await comprobar(tx)
      expect(Number((await tx.gasto.findUniqueOrThrow({where:{nominaId:c.nomina.id}})).monto)).toBe(30000)
      expect(Number((await tx.deudaTrabajador.findUniqueOrThrow({where:{id:d.id}})).montoPendiente)).toBe(10000)
      expect(await leerEstadoCargoHistorico865(tx,c.cargo.cargoId)).toMatchObject({recuperado:1000000,pendiente:1300000})
    })
  })
  it('alcance malformado no convierte texto libre de autorización en un descuento',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      await tx.autorizacionDescuentoDeuda.update({where:{id:c.autorizacion.id},data:{referencia:JSON.stringify({tipo:'QA865-C2B',cargos:[{cargoId:c.cargo.cargoId,maxCentavos:'no-numero'}]})}})
      await tx.fiadoDeduccionPago.create({data:c.header})
      await expect(c.run.$transaction(t=>t.fiadoDeduccionCargo.create({data:c.linea}))).rejects.toThrow('DEDUCCION_865_ALCANCE_NO_ACREDITADO')
      expect(await tx.fiadoDeduccionCargo.count({where:{cargoId:c.cargo.cargoId}})).toBe(0)
    })
  })
  it('rechaza autorización revocada y referencia de otro pago',async()=>{
    await laboratorio(async tx=>{
      const c=await caso(tx);await abrirC2b(tx)
      await expect(c.run.$transaction(t=>t.fiadoDeduccionPago.create({data:{...c.header,fuenteKey:hash(['otro'])}}))).rejects.toThrow('DEDUCCION_865_FUENTE_INVALIDA')
      await tx.autorizacionDescuentoDeuda.update({where:{id:c.autorizacion.id},data:{revocadaAt:new Date()}})
      await expect(c.run.$transaction(t=>t.fiadoDeduccionPago.create({data:c.header}))).rejects.toThrow('DEDUCCION_865_AUTORIZACION_INVALIDA')
    })
  })
})
