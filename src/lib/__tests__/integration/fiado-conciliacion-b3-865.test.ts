import { randomUUID, createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { describe, it, expect, afterAll } from 'vitest'
const db = new PrismaClient()
afterAll(() => db.$disconnect())

async function fixture(op?: 'tercero' | 'sinRegularizacion' | 'casoResuelto' | 'actorDistinto' | 'facturaClienteInconsistente') {
  const key = randomUUID()
  const fingerprint = createHash('sha256').update(key).digest('hex')
  const admin = await db.user.create({ data: { username: `qa-concil-${key}`, password: 'NO-LOGIN', rol: 'ADMIN' } })
  const otroAdmin = await db.user.create({ data: { username: `qa-otro-${key}`, password: 'NO-LOGIN', rol: 'ADMIN' } })
  const cliente = await db.cliente.create({ data: { nombre: 'QA conciliación', telefono: key } })
  const otro = await db.cliente.create({ data: { nombre: 'Otro titular ficticio', telefono: randomUUID() } })
  const repA = await db.trabajador.create({ data: { nombre: 'QA receptor A', rol: 'REPARTIDOR', activo: false } })
  const repB = await db.trabajador.create({ data: { nombre: 'QA receptor B', rol: 'REPARTIDOR' } })
  const a = await db.pedido.create({ data: { clienteId: cliente.id, total: 23000, totalPagado: 23000, saldo: 0, estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO' } })
  const b = await db.pedido.create({ data: { clienteId: op === 'tercero' || op === 'facturaClienteInconsistente' ? otro.id : cliente.id, total: 23000, saldo: 23000, estadoEntrega: 'ENTREGADO' } })
  const fa = await db.factura.create({ data: { numero: `QA-A-${key}`, clienteId: cliente.id, pedidoId: a.id, subtotal: 23000, total: 23000, montoPagado: 23000, saldo: 0 } })
  const fb = await db.factura.create({ data: { numero: `QA-B-${key}`, clienteId: op === 'tercero' ? otro.id : cliente.id, pedidoId: b.id, subtotal: 23000, total: 23000, saldo: 23000 } })
  const batch = randomUUID()
  const r2 = await db.pago.create({ data: { pedidoId: a.id, monto: 23000, metodo: 'EFECTIVO', confirmacion: 'CONFIRMADO', offlineId: batch, recibidoPorId: repB.id } })
  const auditoria = await db.historial.create({ data: { id: `cobro-fiado:entrega:${batch}`, entidad: 'Pedido', registroId: cliente.id, accion: 'UPDATE', datos: '{}' } })
  const regularizacion = await db.regularizacion.create({ data: { lote: `conciliacion865:${key}`, motivo: 'QA reconocimiento', autorizadoPorId: admin.id, ejecutadoPorId: admin.id, simulacionHash: fingerprint } })
  const r1 = await db.pago.create({ data: { pedidoId: a.id, monto: 23000, metodo: 'EFECTIVO', confirmacion: 'CONFIRMADO', ocurridoAt: new Date('2026-12-01T15:00:00Z'), regularizacionId: op === 'sinRegularizacion' ? null : regularizacion.id, recibidoPorId: repA.id } })
  const caso = await db.responsibilityCase.create({ data: { tipo: 'FALTANTE_CAJA', clienteId: cliente.id, trabajadorId: repA.id, pedidoId: a.id, montoEstimado: 23000, descripcion: 'Faltante QA', estado: op === 'casoResuelto' ? 'RESUELTA_SIN_CARGO' : 'ABIERTA' } })
  return { a, b, r1, r2, caso, repA, input: {
    pagoR1Id: r1.id, pagoR2Id: r2.id, facturaOrigenId: fa.id, facturaDestinoId: fb.id,
    casoId: caso.id, auditoriaR2Id: auditoria.id, actorId: op === 'actorDistinto' ? otroAdmin.id : admin.id,
    autorizadoPorId: admin.id, clienteIdEnActo: cliente.id, negocioIdEnActo: null,
    reciboR1Clave: `recibo:${key}`, evidenciaR1Ref: 'prueba-R1', evidenciaIntencionR2Ref: 'prueba intención',
    evidenciaCajaR2Ref: 'prueba caja', autorizacionRef: `autorizacion:${key}`, requestKey: key,
    fingerprint, monto: 23000, fechaRecepcionR2: r2.createdAt,
  } }
}
describe('infraestructura neutra #865 B3 (sin habilitar escritor)', () => {
  it('ancla ambos recibos, acepta trabajador inactivo y no permite edición ni borrado', async () => {
    const { a, b, input, repA } = await fixture()
    const previo = await Promise.all([db.pago.count(), db.deudaTrabajador.count(), db.pedido.findUniqueOrThrow({where:{id:b.id}})])
    const evento = await db.fiadoConciliacion.create({ data: input })
    expect(evento.pagoR1Id).toBe(input.pagoR1Id)
    expect(await db.trabajador.findUnique({where:{id:repA.id}})).toMatchObject({activo:false})
    expect(await db.fiadoConciliacion.count({where:{pagoR2Id:input.pagoR2Id}})).toBe(1)
    await expect(db.fiadoConciliacion.update({where:{id:evento.id},data:{monto:1}})).rejects.toThrow()
    await expect(db.fiadoConciliacion.delete({where:{id:evento.id}})).rejects.toThrow()
    await expect(db.fiadoConciliacion.create({data:{...input, requestKey:randomUUID()}})).rejects.toThrow()
    expect(await Promise.all([db.pago.count(), db.deudaTrabajador.count(), db.pedido.findUniqueOrThrow({where:{id:b.id}})])).toEqual(previo)
    expect(await db.pedido.findUnique({where:{id:a.id}})).toMatchObject({estadoPago:'PAGADO'})
  })
  it.each(['tercero','sinRegularizacion','casoResuelto','actorDistinto','facturaClienteInconsistente'] as const)('rechaza anclas incompatibles: %s', async op => {
    const {input} = await fixture(op)
    await expect(db.fiadoConciliacion.create({data:input})).rejects.toThrow()
    expect(await db.fiadoConciliacion.count({where:{requestKey:input.requestKey}})).toBe(0)
  })
  it('rechaza monto cero y no permite otro recibo para el mismo R2', async () => {
    const {input}=await fixture()
    await expect(db.fiadoConciliacion.create({data:{...input,monto:0}})).rejects.toThrow()
    await db.fiadoConciliacion.create({data:input})
    await expect(db.fiadoConciliacion.create({data:{...input,reciboR1Clave:randomUUID(),autorizacionRef:randomUUID(),requestKey:randomUUID()}})).rejects.toThrow()
  })
  it('la política de escritura no concede modificación ni borrado', async () => {
    const [p] = await db.$queryRawUnsafe<Array<{s:boolean;i:boolean;u:boolean;d:boolean}>>(
      `SELECT has_table_privilege('app_write','public."FiadoConciliacion"','SELECT') s, has_table_privilege('app_write','public."FiadoConciliacion"','INSERT') i, has_table_privilege('app_write','public."FiadoConciliacion"','UPDATE') u, has_table_privilege('app_write','public."FiadoConciliacion"','DELETE') d`)
    expect(p).toEqual({s:true,i:true,u:false,d:false})
  })
})

describe('preview de conciliación sobre estado persistido #865 B3', () => {
  async function prepararPreview() {
    const { leerPreviewConciliacion865 } = await import('../../fiado-conciliacion-preview-865')
    const key = randomUUID()
    const admin = await db.user.create({ data: { username: `qa-prev-${key}`, password: 'NO-LOGIN', rol: 'ADMIN' } })
    const c = await db.cliente.create({ data: { nombre: 'QA preview', telefono: key } })
    const ra = await db.trabajador.create({ data: { nombre: 'QA A inactivo', rol: 'REPARTIDOR', activo: false } })
    const rb = await db.trabajador.create({ data: { nombre: 'QA B', rol: 'REPARTIDOR' } })
    const a = await db.pedido.create({ data: { clienteId: c.id, total: 23000, totalPagado: 23000, saldo: 0, estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO' } })
    const b = await db.pedido.create({ data: { clienteId: c.id, total: 23000, saldo: 23000, estadoEntrega: 'ENTREGADO', entregadoAt: new Date('2026-12-02T16:00:00Z') } })
    await db.entregaExigible.create({ data: { pedidoId: b.id, entregadoAt: new Date('2026-12-02T16:00:00Z'), valorEntregado: 23000, lineas: [{producto:'PACA_AGUA',cantidad:10,precioCents:230000}] } })
    const fa = await db.factura.create({ data: { numero: `QA-PA-${key}`, clienteId: c.id, pedidoId: a.id, subtotal: 23000, total: 23000, montoPagado: 23000, saldo: 0, estado:'PAGADA' } })
    const fb = await db.factura.create({ data: { numero: `QA-PB-${key}`, clienteId: c.id, pedidoId: b.id, subtotal: 23000, total: 23000, saldo: 23000 } })
    const ref = randomUUID()
    const pago = await db.pago.create({ data: { pedidoId: a.id, monto: 23000, metodo: 'EFECTIVO', confirmacion:'CONFIRMADO', recibidoPorId: rb.id, offlineId: ref } })
    await db.historial.create({ data: { id: `cobro-fiado:entrega:${ref}`, entidad:'Pedido', accion:'UPDATE', registroId:c.id, datos: JSON.stringify({
      operacion:'COBRO_FIADO_V2', huella:key, origen:'ENTREGA_RUTA', pedidoEntregadoId:b.id, recibidoPorId:rb.id,
      resultado:{referencia:ref,clienteId:c.id,montoRecibido:23000,montoAplicado:23000,montoSobrante:0,pagosAplicados:[{pedidoId:a.id,numero:a.numero,montoAplicado:23000}]}
    }) } })
    await db.entregaEncargado.create({ data: { fecha:new Date('2026-12-02T00:00:00Z'), encargadoId:admin.id, registradaPorId:admin.id, total:23000, items:{create:{pagoId:pago.id,monto:23000}} } })
    const solicitud = {
      clienteId:c.id,pagoR2Id:pago.id,facturaDestinoId:fb.id,fechaR1:'2026-12-01T15:00:00-05:00',
      reciboR1:{reciboId:`QA-R1:${key}`,evidenciaRef:'soporte-R1-revisado-QA',facturaId:fa.id,receptorId:ra.id,metodo:'EFECTIVO' as const,montoCentavos:2300000,estado:'ACREDITADO_NO_REGISTRADO_NO_ENTREGADO' as const},
      intencionR2:{estado:'ACREDITADA' as const,facturaId:fb.id,evidenciaRef:'soporte-intención-R2-revisado-QA'},
    }
    return { leerPreviewConciliacion865, solicitud, a,b,ra,c,admin,fa,fb,pago }
  }
  it('deriva saldos, pago, caja y nexo; no escribe ni infiere intención', async () => {
    const { leerPreviewConciliacion865, solicitud, b } = await prepararPreview()
    const conteo = () => Promise.all([db.pago.count(),db.fiadoConciliacion.count(),db.historial.count(),db.deudaTrabajador.count()])
    const antes=await conteo()
    const primera = await leerPreviewConciliacion865(db,solicitud)
    expect(primera).toMatchObject({estado:'PREVIEW',propuesta:{estado:'PROPUESTA_DISTINTA',montoCentavos:2300000,ingresoNuevoCentavos:0,facturaDestino:{saldoPropuestoCentavos:0}}})
    expect(await leerPreviewConciliacion865(db,{...solicitud,intencionR2:{evidenciaRef:solicitud.intencionR2.evidenciaRef,facturaId:solicitud.intencionR2.facturaId,estado:'ACREDITADA'}})).toEqual(primera)
    expect(await leerPreviewConciliacion865(db,{...solicitud,intencionR2:{estado:'INCIERTA'}})).toMatchObject({estado:'REQUIERE_REVISION',motivo:'DESTINO_INCIERTO'})
    expect(await leerPreviewConciliacion865(db,{...solicitud,fechaR1:'2026-12-01'})).toMatchObject({estado:'REQUIERE_REVISION'})
    expect(await conteo()).toEqual(antes)
    expect(await db.pedido.findUniqueOrThrow({where:{id:b.id}})).toMatchObject({saldo:b.saldo,totalPagado:b.totalPagado})
  })
  it('una actualización del pedido invalida la versión y un caso existente detiene la propuesta', async () => {
    const { leerPreviewConciliacion865, solicitud,b,a,c,ra } = await prepararPreview()
    const anterior=await leerPreviewConciliacion865(db,solicitud)
    expect(anterior.estado).toBe('PREVIEW')
    await db.pedido.update({where:{id:b.id},data:{entregaNoAntesDe:'10:00'}})
    const nuevo=await leerPreviewConciliacion865(db,solicitud)
    expect(nuevo.estado).toBe('PREVIEW')
    if(anterior.estado==='PREVIEW'&&nuevo.estado==='PREVIEW')expect(nuevo.version).not.toBe(anterior.version)
    await db.responsibilityCase.create({data:{tipo:'FALTANTE_CAJA',pedidoId:a.id,clienteId:c.id,trabajadorId:ra.id,montoEstimado:23000,descripcion:'Existente QA'}})
    expect(await leerPreviewConciliacion865(db,solicitud)).toEqual({estado:'REQUIERE_REVISION',motivo:'CASO_EXISTENTE'})
  })
})
