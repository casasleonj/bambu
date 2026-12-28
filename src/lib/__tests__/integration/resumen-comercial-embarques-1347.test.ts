import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest'
import { randomUUID } from 'crypto'
import { testPrisma as db,resetAndSeed,disconnect,getAdminUser } from './setup'
import { leerResumenFisicoEmbarques } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { coleccionarPagosDeMision } from '@/modules/embarques/application/use-cases/cerrar-embarque-caja.helper'
import { idConsumoBonoPago, OPERACION_CONSUMO_BONO } from '@/lib/bono-saldo-favor'
import { CAPTURA_ENTREGA_PEDIDO } from '@/lib/entrega-fisica-viva'
import { canVerImportesEmbarque } from '@/lib/permissions'
let trabajadorId:string,adminId:string,clienteId:string,sec=1
const hora=(dia:number,h=15)=>new Date(`2026-12-${dia}T${h.toString().padStart(2,'0')}:00:00Z`)
async function mision(estado:'ABIERTO'|'EN_RUTA'|'CERRADO',dia=27,base=0){
  const n=sec++
  const e=await db.embarque.create({data:{trabajadorId,estado,fecha:hora(dia),numeroDia:n,baseDinero:base,
    ...(estado!=='ABIERTO'?{despachadoAt:hora(dia,12),jornadaDespacho:new Date(`2026-12-${dia}T00:00Z`),numeroViajeDia:n}:{})}})
  const c=await db.embarqueCarga.create({data:{embarqueId:e.id}})
  await db.embarqueCargaProducto.create({data:{cargaId:c.id,producto:'PACA_AGUA',cantidad:200}})
  await db.embarqueProducto.create({data:{embarqueId:e.id,producto:'PACA_AGUA',cargadas:200}})
  return e.id
}
async function pedido(embarqueId:string|null,cantidad:number,entregado:number,precio:number,pagado:number,estadoEntrega:'PENDIENTE'|'EN_RUTA'|'ENTREGADO'|'CANCELADO'='PENDIENTE'){
  const total=cantidad*precio
  return db.pedido.create({data:{clienteId,embarqueId,canal:'DOMICILIO',estadoEntrega,createdById:adminId,
    total,totalPagado:pagado,saldo:total-pagado,estadoPago:estadoEntrega==='CANCELADO'?'ANULADO':pagado===0?'PENDIENTE':pagado===total?(estadoEntrega==='ENTREGADO'?'PAGADO':'ANTICIPADO'):'PARCIAL',
    items:{create:[{producto:'PACA_AGUA',cantPedido:cantidad,cantEntrega:entregado,precio,subtotal:total}]}}})
}
const pago=(pedidoId:string,monto:number,metodo:'EFECTIVO'|'NEQUI'|'DAVIPLATA'|'BONO'='EFECTIVO',embarqueId:string|null=null,dia=26,confirmacion:'REPORTADO'|'CONFIRMADO'='CONFIRMADO')=>
  db.pago.create({data:{pedidoId,monto,metodo,embarqueId,createdAt:hora(dia),confirmacion}})
const entrega=(embarqueId:string,pedidoId:string,cantidad:number,dia:number)=>
  db.embarqueMovimiento.create({data:{embarqueId,tipo:'ENTREGA',producto:'PACA_AGUA',cantidad,origen:'VEHICULO',destino:'CLIENTE',createdAt:hora(dia),metadata:{captura:CAPTURA_ENTREGA_PEDIDO,pedidoId,eventoEntregaId:randomUUID()}}})
const leer=(ids:string[],importes=true)=>db.$transaction(tx=>leerResumenFisicoEmbarques(tx,ids,importes),{isolationLevel:'RepeatableRead'})

describe('#1347 importes por embarque con PostgreSQL',()=>{
  beforeAll(async()=>{
    await resetAndSeed()
    trabajadorId=(await db.trabajador.findFirstOrThrow()).id
    adminId=(await getAdminUser()).id
    clienteId=(await db.cliente.create({data:{nombre:'QA financiero sintético',telefono:'3000001347',direccion:'QA'}})).id
    vi.stubEnv('EMBARQUE_ENTREGA_VIVA_DESDE','2020-01-01')
  })
  afterAll(async()=>{vi.unstubAllEnvs();await disconnect()})
  it('104 pedidos incluyen los que no salen en la muestra y separan anticipos/BONO',async()=>{
    const e=await mision('ABIERTO'),p=await pedido(e,10,0,10000,30000)
    await pago(p.id,20000)
    const bono=await pago(p.id,10000,'BONO')
    await db.historial.create({data:{id:idConsumoBonoPago(bono.id),entidad:'Pago',registroId:bono.id,accion:'UPDATE',datos:JSON.stringify({operacion:OPERACION_CONSUMO_BONO,clienteId,metodo:'BONO',monto:10000})}})
    const ids=Array.from({length:103},()=>randomUUID())
    await db.pedido.createMany({data:ids.map(id=>({id,clienteId,embarqueId:e,canal:'DOMICILIO',total:100,totalPagado:0,saldo:100,estadoEntrega:'PENDIENTE',estadoPago:'PENDIENTE'}))})
    await db.pedidoItem.createMany({data:ids.map(pedidoId=>({pedidoId,producto:'PACA_AGUA',cantPedido:1,cantEntrega:0,precio:100,subtotal:100}))})
    const r=(await leer([e])).get(e)!
    expect(r.comercial?.pendientes).toMatchObject({valor:110300,pagadoFueraRuta:20000,saldoFavorRegistrado:10000,saldoFavorSinVerificar:0,porCobrar:80300})
    expect(r.comercial?.ventas?.valor).toBe(0)
    expect(r.comercial?.ruta.efectivoRegistrado).toBe(0)
    expect((await leer([e],false)).get(e)?.comercial).toBeUndefined()
    expect(['ADMIN','CONTADOR'].every(canVerImportesEmbarque)).toBe(true)
    expect(['ASISTENTE','REPARTIDOR','SELLADOR',undefined].some(canVerImportesEmbarque)).toBe(false)
  })
  it('A4/B2 no duplica valor ni cobros: caja conserva deuda antigua y sobrante separados',async()=>{
    const a=await mision('CERRADO',25), b=await mision('EN_RUTA',27,20000)
    const p=await pedido(b,10,6,10000,55000,'EN_RUTA')
    await entrega(a,p.id,4,25);await entrega(b,p.id,2,27)
    await pago(p.id,30000,'EFECTIVO',null,24)
    await pago(p.id,20000,'EFECTIVO',b,27)
    await pago(p.id,5000,'NEQUI',b,27,'CONFIRMADO')
    const viejo=await pedido(a,2,2,10000,8000,'ENTREGADO')
    await entrega(a,viejo.id,2,25)
    await pago(viejo.id,8000,'DAVIPLATA',b,27,'REPORTADO')
    await db.ingresoSaldoFavor.createMany({data:[{clienteId,embarqueId:b,metodo:'EFECTIVO',monto:1000,origen:'PAGAR_FIADO',offlineId:randomUUID()},
      {clienteId,embarqueId:b,metodo:'NEQUI',monto:2000,origen:'PAGAR_FIADO',offlineId:randomUUID()}]})
    await db.gasto.createMany({data:[{embarqueId:b,categoria:'QA',descripcion:'Combustible sintético',monto:2000,metodoPago:'EFECTIVO'},
      {embarqueId:b,categoria:'QA',descripcion:'Gasto digital sintético',monto:3000,metodoPago:'NEQUI'}]})
    const antes=await db.pago.count()
    const r=await leer([a,b]), ra=r.get(a)!.comercial!,rb=r.get(b)!.comercial!
    expect(ra.ventas?.valor).toBe(60000)
    expect(rb.ventas).toMatchObject({valor:20000,porCobrar:5000})
    expect(rb.pendientes).toMatchObject({valor:40000,porCobrar:40000})
    // Pago(s) con misma createdAt se desempatan por ID, no se inventa orden.
    expect(rb.ventas!.cobroRutaEfectivo!+rb.ventas!.cobroRutaDigital!).toBe(15000)
    expect(rb.cobroOtrasEntregas!.efectivo+rb.cobroOtrasEntregas!.digital).toBe(18000)
    expect(rb.ruta).toMatchObject({base:20000,gastosEfectivo:2000,gastosDigitales:3000,saldoFavorRecibido:3000,saldoFavorRecibidoEfectivo:1000,saldoFavorRecibidoDigital:2000,efectivoRegistrado:21000,efectivoEsperadoSegunRegistros:39000})
    expect(rb.ruta.pagosPorMetodo).toEqual(expect.arrayContaining([expect.objectContaining({metodo:'NEQUI',confirmado:5000}),expect.objectContaining({metodo:'DAVIPLATA',reportado:8000})]))
    const canon=await coleccionarPagosDeMision(db,b)
    expect(rb.ruta.efectivoRegistrado).toBe(canon.filter(g=>g.metodo==='EFECTIVO').reduce((s,g)=>s+g.monto,0))
    expect(await db.pago.count()).toBe(antes)
  })
  it('crédito sin comprobación y aplicación automática sin movimiento no afirman saldo cero',async()=>{
    const e=await mision('ABIERTO')
    const p=await pedido(e,1,0,10000,10000);await pago(p.id,10000,'BONO')
    const r=(await leer([e])).get(e)!.comercial!
    expect(r.pendientes).toMatchObject({valor:10000,saldoFavorRegistrado:10000,saldoFavorSinVerificar:10000,porCobrar:null})
    const f=await mision('ABIERTO');await pedido(f,1,0,10000,5000)
    expect((await leer([f])).get(f)!.comercial!.pendientes).toMatchObject({valor:10000,porCobrar:null,pagadoFueraRuta:null,pagadoSinDesglose:5000})
  })
  it('mercancía libre no vendida no es ingreso; la venta diferida vale solo en la misión de entrega',async()=>{
    const a=await mision('EN_RUTA',25),b=await mision('EN_RUTA',27)
    const libre=await pedido(a,3,3,2500,0,'ENTREGADO')
    await db.pedido.update({where:{id:libre.id},data:{origen:'VENTA_LIBRE',embarqueOrigenId:a,fecha:hora(25),entregadoAt:hora(25)}})
    const diferida=await pedido(b,2,2,2500,0,'ENTREGADO')
    await db.pedido.update({where:{id:diferida.id},data:{origen:'VENTA_LIBRE',embarqueOrigenId:a}})
    await entrega(b,diferida.id,2,27)
    const sinVentas=await mision('ABIERTO')
    const r=await leer([a,b,sinVentas])
    expect(r.get(a)!.comercial!.ventas?.valor).toBe(7500)
    expect(r.get(b)!.comercial!.ventas?.valor).toBe(5000)
    expect(r.get(sinVentas)!.comercial!.pendientes?.valor).toBe(0)
    expect(r.get(sinVentas)!.comercial!.ventas?.valor).toBe(0)
    expect(r.get(sinVentas)!.disponibles?.PACA_AGUA).toBe(200)
  })

  it('entrega real con auditoría de resultado legada no convierte cantidades/importes en no verificados',async()=>{
    const e=await mision('EN_RUTA'),p=await pedido(e,10,10,10000,40000,'ENTREGADO')
    await pago(p.id,40000,'EFECTIVO',null,27)
    const movimiento=await entrega(e,p.id,10,27)
    const eventoId=(movimiento.metadata as {eventoEntregaId:string}).eventoEntregaId
    const base={accion:'ENTREGA',estadoEntrega:'ENTREGADO',estadoPago:'PARCIAL'}
    await db.historial.createMany({data:[
      {entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:adminId,fecha:movimiento.createdAt,
        datos:JSON.stringify({...base,parcial:false,consultaEntrega:{version:1,fecha:movimiento.createdAt.toISOString(),embarqueSalidaId:e,eventoEntregaId:eventoId,repartidorId:trabajadorId,cantidades:[{producto:'PACA_AGUA',cantidad:10}]}})},
      {entidad:'Pedido',registroId:p.id,accion:'UPDATE',usuarioId:adminId,fecha:new Date(+movimiento.createdAt+6),datos:JSON.stringify(base)},
    ]})
    const r=(await leer([e])).get(e)!
    expect(r.entregadasPedidos?.PACA_AGUA).toBe(10)
    expect(r.asignadasPedidos?.PACA_AGUA).toBe(10)
    expect(r.comercial?.ventas).toMatchObject({valor:100000,pagadoFueraRuta:40000,porCobrar:60000})
    expect(r.comercial?.ruta.efectivoRegistrado).toBe(0)
  })

})
