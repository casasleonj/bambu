import { randomUUID, createHash } from 'node:crypto'
import { PrismaClient, type Prisma } from '@prisma/client'
import { describe, it, expect, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
const auth865 = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth', () => ({ auth: auth865 }))
vi.mock('next/cache', () => ({ unstable_cache: (fn: (...args: unknown[]) => unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
const db = new PrismaClient()
afterAll(() => db.$disconnect())

// Los recibos de prueba que sí persisten respetan la numeración de la app.
// MAX+1 legado no admite prefijos QA mezclados con COR-00000.
async function numeroCorreccionQA() {
  const {getNextNumero}=await import('../../sequence')
  return 'COR-'+String(await getNextNumero(db,{model:'correccionAbono',field:'numero'})).padStart(5,'0')
}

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
  const recibida=await db.entregaEncargado.create({data:{fecha:new Date('2026-12-02T00:00:00Z'),encargadoId:admin.id,registradaPorId:admin.id,total:23000,items:{create:{pagoId:r2.id,monto:23000}}},include:{items:true}})
  const regularizacion = await db.regularizacion.create({ data: { lote: `conciliacion865:${key}`, motivo: 'QA reconocimiento', autorizadoPorId: admin.id, ejecutadoPorId: admin.id, simulacionHash: fingerprint } })
  const r1 = await db.pago.create({ data: { pedidoId: a.id, monto: 23000, metodo: 'EFECTIVO', confirmacion: 'CONFIRMADO', ocurridoAt: new Date('2026-12-01T15:00:00Z'), regularizacionId: op === 'sinRegularizacion' ? null : regularizacion.id, recibidoPorId: repA.id } })
  const caso = await db.responsibilityCase.create({ data: { tipo: 'FALTANTE_CAJA', clienteId: cliente.id, trabajadorId: repA.id, pedidoId: a.id, montoEstimado: 23000, descripcion: 'Faltante QA', estado: op === 'casoResuelto' ? 'RESUELTA_SIN_CARGO' : 'ABIERTA' } })
  return { a, b, r1, r2, caso, repA, input: {
    pagoR1Id: r1.id, pagoR2Id: r2.id, facturaOrigenId: fa.id, facturaDestinoId: fb.id,
    casoId: caso.id, auditoriaR2Id: auditoria.id, actorId: op === 'actorDistinto' ? otroAdmin.id : admin.id,
    autorizadoPorId: admin.id, clienteIdEnActo: cliente.id, negocioIdEnActo: null,
    reciboR1Clave: `recibo:${key}`, evidenciaR1Ref: 'prueba-R1', evidenciaIntencionR2Ref: 'prueba intención',
    evidenciaCajaR2Ref: 'EntregaEncargadoItem:'+recibida.items[0].id, autorizacionRef: `autorizacion:${key}`, requestKey: key,
    fingerprint, previewVersion:fingerprint, monto: 23000, fechaRecepcionR2: r2.createdAt,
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
  it.each(['CON_CARGO','SIN_CARGO'] as const)('un caso de conciliación histórica no puede cerrar por el resolutor legado: %s', async resolucion => {
    const { input, caso, repA } = await fixture()
    await db.fiadoConciliacion.create({data:input})
    const { ResolverResponsibilityCaseUseCase } = await import('@/modules/embarques/application/use-cases/ResolverResponsibilityCaseUseCase')
    const antes=await db.deudaTrabajador.count({where:{trabajadorId:repA.id}})
    await expect(new ResolverResponsibilityCaseUseCase().execute({caseId:caso.id,resolucion,resueltoPorId:input.actorId,autorizadoPorId:input.actorId,motivo:'QA solo sintético'})).rejects.toThrow('CONCILIACION_865_REQUIERE_REVISION_DEDICADA')
    expect(await db.deudaTrabajador.count({where:{trabajadorId:repA.id}})).toBe(antes)
    expect(await db.responsibilityCase.findUniqueOrThrow({where:{id:caso.id}})).toMatchObject({estado:'ABIERTA',hechoEconomicoId:null})
  })
  it('la base rechaza presentar R1 como dinero entregado y modificar su caso sin resolución dedicada', async () => {
    const { input, caso } = await fixture()
    await db.fiadoConciliacion.create({data:input})
    await expect(db.entregaEncargado.create({data:{fecha:new Date('2026-12-23T00:00:00Z'),encargadoId:input.actorId,registradaPorId:input.actorId,total:23000,items:{create:{pagoId:input.pagoR1Id,monto:23000}}}})).rejects.toThrow('CONCILIACION_865_PROTEGIDA')
    await expect(db.responsibilityCase.update({where:{id:caso.id},data:{estado:'RESUELTA_SIN_CARGO'}})).rejects.toThrow('CONCILIACION_865_PROTEGIDA')
  })
  it('la base rechaza modificar el caso histórico por una escritura directa', async () => {
    const { input, caso }=await fixture()
    await db.fiadoConciliacion.create({data:input})
    await expect(db.responsibilityCase.update({where:{id:caso.id},data:{estado:'RESUELTA_CON_CARGO',autorizadoPorId:input.actorId,resueltoPorId:input.actorId}})).rejects.toThrow('CONCILIACION_865_PROTEGIDA')
  })
  it('no permite cambiar un pedido conciliado y su factura a otro cliente sin unificación acreditada', async () => {
    const {input,b}=await fixture()
    await db.fiadoConciliacion.create({data:input})
    const tercero=await db.cliente.create({data:{nombre:'QA otro titular',telefono:randomUUID()}})
    await expect(db.$transaction(async tx=>{
      await tx.pedido.update({where:{id:b.id},data:{clienteId:tercero.id}})
      await tx.factura.update({where:{id:input.facturaDestinoId},data:{clienteId:tercero.id}})
    })).rejects.toThrow('CONCILIACION_865_PROTEGIDA')
    expect((await db.pedido.findUniqueOrThrow({where:{id:b.id}})).clienteId).toBe(input.clienteIdEnActo)
  })
  it('permite la secuencia transaccional de unificación N:1 con alias creado al final, sin modificar el hecho histórico', async () => {
    const {input,a,b,caso}=await fixture()
    const evento=await db.fiadoConciliacion.create({data:input})
    const origen=await db.cliente.findUniqueOrThrow({where:{id:input.clienteIdEnActo}})
    const destino=await db.cliente.create({data:{nombre:'QA titular conservado',telefono:randomUUID()}})
    // Simula solamente el orden SQL documentado de #759; no valida
    // ni sustituye su procedimiento administrativo de coincidencia telefónica.
    await db.$transaction(async tx=>{
      await tx.factura.updateMany({where:{clienteId:origen.id},data:{clienteId:destino.id}})
      await tx.pedido.updateMany({where:{clienteId:origen.id},data:{clienteId:destino.id}})
      await tx.responsibilityCase.update({where:{id:caso.id},data:{clienteId:destino.id}})
      await tx.cliente.update({where:{id:origen.id},data:{activo:false,telefono:''}})
      await tx.clienteUnificacion.create({data:{origenId:origen.id,destinoId:destino.id,operacionId:randomUUID(),motivo:'QA orden de unificación sintético',autorId:input.actorId,perfilOrigen:JSON.parse(JSON.stringify(origen)),relaciones:{}}})
    })
    expect(await db.fiadoConciliacion.findUniqueOrThrow({where:{id:evento.id}})).toEqual(evento)
    const pedidos=await db.pedido.findMany({where:{id:{in:[a.id,b.id]}}})
    expect(pedidos.every(x=>x.clienteId===destino.id)).toBe(true)
    expect(await db.responsibilityCase.findUniqueOrThrow({where:{id:caso.id}})).toMatchObject({clienteId:destino.id,estado:'ABIERTA'})
    const negocio=await db.negocio.create({data:{clienteId:destino.id,nombre:'QA negocio distinto'}})
    await expect(db.pedido.update({where:{id:b.id},data:{negocioId:negocio.id}})).rejects.toThrow('CONCILIACION_865_PROTEGIDA')
  })
  it('rechaza monto cero y no permite otro recibo para el mismo R2', async () => {
    const {input}=await fixture()
    await expect(db.fiadoConciliacion.create({data:{...input,monto:0}})).rejects.toThrow()
    await db.fiadoConciliacion.create({data:input})
    await expect(db.fiadoConciliacion.create({data:{...input,reciboR1Clave:randomUUID(),autorizacionRef:randomUUID(),requestKey:randomUUID()}})).rejects.toThrow()
  })
  it('app_write privado ve el evento y la guarda rechaza cambiar R2; no hay política pública', async () => {
    const { r2,input }=await fixture()
    await db.fiadoConciliacion.create({data:input})
    await expect(db.$transaction(async tx=>{
      // Solo fixtures: reproducir los permisos de escritura de la aplicación, revertidos al fallar.
      await tx.$executeRaw`GRANT USAGE ON SCHEMA public TO app_write`
      await tx.$executeRaw`GRANT SELECT, UPDATE ON public."Pago" TO app_write`
      await tx.$executeRaw`CREATE POLICY qa865_pago ON public."Pago" FOR ALL TO app_write USING (true) WITH CHECK (true)`
      await tx.$executeRaw`SET LOCAL ROLE app_write`
      expect(await tx.fiadoConciliacion.count({where:{pagoR2Id:r2.id}})).toBe(1)
      await tx.$executeRaw`UPDATE public."Pago" SET monto=22000 WHERE id=${r2.id}`
    })).rejects.toThrow('CONCILIACION_865_PROTEGIDA')
    expect(Number((await db.pago.findUniqueOrThrow({where:{id:r2.id}})).monto)).toBe(23000)
    const politicas = await db.$queryRaw<Array<{roles:string[]}>>`SELECT roles FROM pg_policies WHERE tablename='FiadoConciliacion' AND schemaname='public'`
    expect(politicas.length).toBeGreaterThan(0)
    expect(politicas.every(p=>p.roles.every(r=>r==='app_write'||r==='app_read'))).toBe(true)
  })
  it('protege recibos consumidos y sus espejos, correcciones y precios; no bloquea otro recibo', async () => {
    const { a,b,r1,r2,input }=await fixture()
    const item=await db.pedidoItem.create({ data:{pedidoId:b.id,producto:'PACA_AGUA',cantPedido:10,cantEntrega:10,precio:2300,subtotal:23000} })
    const espejo=await db.abono.create({ data:{numero:`QA-ABO-${randomUUID()}`,facturaId:input.facturaOrigenId,clienteId:input.clienteIdEnActo,pedidoId:a.id,monto:23000,metodoPago:'EFECTIVO',origenCobro:'ESPEJO_PAGO',pagoOrigenId:r2.id} })
    await db.fiadoConciliacion.create({data:input})
    const protegido='CONCILIACION_865_PROTEGIDA'
    await expect(db.pago.update({where:{id:r2.id},data:{monto:22000}})).rejects.toThrow(protegido)
    await expect(db.pago.update({where:{id:r1.id},data:{ocurridoAt:new Date('2026-12-04T12:00:00Z')}})).rejects.toThrow(protegido)
    await expect(db.correccionAbono.create({data:{numero:`QA-COR-${randomUUID()}`,pagoId:r1.id,tipo:'MONTO',montoRevertido:1000,motivo:'QA no debe revertir',autorizadoPorId:input.autorizadoPorId}})).rejects.toThrow(protegido)
    await expect(db.correccionAbono.create({data:{numero:`QA-COR-${randomUUID()}`,abonoId:espejo.id,tipo:'MONTO',montoRevertido:1000,motivo:'QA no debe revertir',autorizadoPorId:input.autorizadoPorId}})).rejects.toThrow(protegido)
    await expect(db.pagoFechaCorreccion.create({data:{pagoId:r2.id,fechaAnterior:r2.createdAt,fechaNueva:new Date('2026-12-04T12:00:00Z'),motivo:'QA fecha',corregidoPorId:input.autorizadoPorId}})).rejects.toThrow(protegido)
    await expect(db.abono.update({where:{id:espejo.id},data:{monto:22000}})).rejects.toThrow(protegido)
    await expect(db.abono.delete({where:{id:espejo.id}})).rejects.toThrow(protegido)
    await expect(db.pedido.update({where:{id:b.id},data:{total:22000,saldo:22000}})).rejects.toThrow(protegido)
    await expect(db.pedido.update({where:{id:a.id},data:{estadoEntrega:'ANULADO'}})).rejects.toThrow(protegido)
    await expect(db.factura.update({where:{id:input.facturaDestinoId},data:{total:22000,subtotal:22000,saldo:22000}})).rejects.toThrow(protegido)
    await expect(db.pedidoItem.update({where:{id:item.id},data:{precio:2200}})).rejects.toThrow(protegido)
    const otro=await db.pago.create({data:{pedidoId:b.id,monto:1000,metodo:'EFECTIVO',confirmacion:'CONFIRMADO'}})
    const nueva=await db.correccionAbono.create({data:{numero:await numeroCorreccionQA(),pagoId:otro.id,tipo:'MONTO',montoRevertido:100,motivo:'QA recibo distinto',autorizadoPorId:input.autorizadoPorId}})
    expect(nueva.pagoId).toBe(otro.id)
    expect(await db.pago.findUnique({where:{id:r2.id}})).toEqual(r2)
  })
  it('no admite reconocer un recibo que ya tiene una corrección previa', async () => {
    const { r2,input }=await fixture()
    await db.correccionAbono.create({data:{numero:await numeroCorreccionQA(),pagoId:r2.id,tipo:'MONTO',montoRevertido:100,motivo:'QA previo',autorizadoPorId:input.autorizadoPorId}})
    await expect(db.fiadoConciliacion.create({data:input})).rejects.toThrow('FIADO_CONCILIACION_865_NEXO_INVALIDO')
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
    const a = await db.pedido.create({ data: { clienteId: c.id, total: 23000, totalPagado: 23000, saldo: 0, estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO', fecha:new Date('2026-12-01T15:00:00Z'), createdAt:new Date('2026-12-01T15:00:00Z'), entregadoAt:new Date('2026-12-01T17:00:00Z') } })
    const b = await db.pedido.create({ data: { clienteId: c.id, total: 23000, saldo: 23000, estadoEntrega: 'ENTREGADO', fecha:new Date('2026-12-02T15:00:00Z'), createdAt:new Date('2026-12-02T15:00:00Z'), entregadoAt: new Date('2026-12-02T16:00:00Z') } })
    await db.entregaExigible.create({ data: { pedidoId: b.id, entregadoAt: new Date('2026-12-02T16:00:00Z'), valorEntregado: 23000, lineas: [{producto:'PACA_AGUA',cantidad:10,precioCents:230000}] } })
    const fa = await db.factura.create({ data: { numero: `QA-PA-${key}`, clienteId: c.id, pedidoId: a.id, subtotal: 23000, total: 23000, montoPagado: 23000, saldo: 0, estado:'PAGADA' } })
    const fb = await db.factura.create({ data: { numero: `QA-PB-${key}`, clienteId: c.id, pedidoId: b.id, subtotal: 23000, total: 23000, saldo: 23000 } })
    const ref = randomUUID()
    const pago = await db.pago.create({ data: { pedidoId: a.id, monto: 23000, metodo: 'EFECTIVO', confirmacion:'CONFIRMADO', recibidoPorId: rb.id, offlineId: ref, createdAt:new Date('2026-12-02T17:00:00Z') } })
    await db.historial.create({ data: { id: `cobro-fiado:entrega:${ref}`, entidad:'Pedido', accion:'UPDATE', registroId:c.id, datos: JSON.stringify({
      operacion:'COBRO_FIADO_V2', huella:key, origen:'ENTREGA_RUTA', pedidoEntregadoId:b.id, recibidoPorId:rb.id,
      resultado:{referencia:ref,clienteId:c.id,montoRecibido:23000,montoAplicado:23000,montoSobrante:0,pagosAplicados:[{pedidoId:a.id,numero:a.numero,montoAplicado:23000}]}
    }) } })
    await db.entregaEncargado.create({ data: { fecha:new Date('2026-12-02T00:00:00Z'), encargadoId:admin.id, registradaPorId:admin.id, total:23000, items:{create:{pagoId:pago.id,monto:23000}} } })
    const {prepararSoportes865, referenciaSoportes865, claveReciboHistorico865}=await import('../../fiado-conciliacion-soportes-865')
    const doc=(tipo:string)=>({referencia:tipo+'-'+key,base64:Buffer.from('%PDF-SINTETICO-'+tipo+'-'+key).toString('base64')})
    const soportes=prepararSoportes865({facturaDestinoId:fb.id,pagoR2Id:pago.id,receptorR1Id:ra.id,fechaR1:'2026-12-01T15:00:00-05:00',metodoR1:'EFECTIVO',montoR1Centavos:2300000,reciboR1:doc('R1'),cajaR1:doc('CAJA'),intencionR2:doc('R2'),revisionAdministrativa:true})
    const refs=referenciaSoportes865(soportes)
    const solicitud = {
      clienteId:c.id,pagoR2Id:pago.id,facturaDestinoId:fb.id,fechaR1:'2026-12-01T15:00:00-05:00',
      reciboR1:{reciboId:claveReciboHistorico865(ra.id,doc('R1').referencia),evidenciaRef:refs.r1,facturaId:fa.id,receptorId:ra.id,metodo:'EFECTIVO' as const,montoCentavos:2300000,estado:'ACREDITADO_NO_REGISTRADO_NO_ENTREGADO' as const},
      intencionR2:{estado:'ACREDITADA' as const,facturaId:fb.id,evidenciaRef:refs.r2},
    }
    return { leerPreviewConciliacion865, solicitud, soportes, a,b,ra,c,admin,fa,fb,pago }
  }
  it('solo propone R2 con nexo exacto a la factura B, no por importe coincidente', async () => {
    const { c, a, b, fa, fb, pago, admin } = await prepararPreview()
    const { leerCandidatosConciliacion865 } = await import('../../fiado-conciliacion-candidatos-865')
    const falso = await db.pago.create({ data: { pedidoId:a.id, monto:23000, metodo:'EFECTIVO',
      recibidoPorId:pago.recibidoPorId, offlineId:randomUUID(), confirmacion:'CONFIRMADO' } })
    const otroCliente = await db.cliente.create({ data: { nombre:'QA distinto', telefono:randomUUID() } })
    const otroPedido = await db.pedido.create({ data: { clienteId:otroCliente.id, total:23000, saldo:23000, estadoEntrega:'ENTREGADO', createdById:admin.id } })
    const otraFactura = await db.factura.create({ data: { clienteId:otroCliente.id, pedidoId:otroPedido.id, numero:randomUUID(), subtotal:23000, total:23000, saldo:23000 } })
    const antes = await db.fiadoConciliacion.count()
    expect(await leerCandidatosConciliacion865(db, fb.id)).toMatchObject({
      estado:'LECTURA', facturaDestino:{id:fb.id, saldoCentavos:2300000},
      candidatos:[{pagoId:pago.id, facturaOrigen:{id:fa.id}, montoCentavos:2300000}],
    })
    expect(await leerCandidatosConciliacion865(db, otraFactura.id)).toMatchObject({estado:'LECTURA',candidatos:[]})
    expect(await leerCandidatosConciliacion865(db, 'no-existe')).toMatchObject({estado:'REQUIERE_REVISION'})
    expect(await leerCandidatosConciliacion865(db, fb.id, {desde:new Date('2000-01-01'),hasta:new Date('2000-01-02')})).toMatchObject({estado:'LECTURA',candidatos:[]})
    expect(await db.fiadoConciliacion.count()).toBe(antes)
    expect(await db.pago.findUnique({where:{id:falso.id}})).not.toBeNull()
    expect(await db.pedido.findUnique({where:{id:b.id}})).toMatchObject({clienteId:c.id,saldo:b.saldo})
  })
  it('candidatos: límite 50, trazas válidas y filtro negativo sin reinterpretar dinero', async () => {
    const { c,a,b,fb,pago }=await prepararPreview()
    const { leerCandidatosConciliacion865 }=await import('../../fiado-conciliacion-candidatos-865')
    for(let i=0;i<49;i++){
      const ref=randomUUID()
      await db.pago.create({data:{pedidoId:a.id,monto:1,metodo:'EFECTIVO',confirmacion:'CONFIRMADO',recibidoPorId:pago.recibidoPorId,offlineId:ref}})
      await db.historial.create({data:{id:`cobro-fiado:entrega:${ref}`,entidad:'Pedido',accion:'UPDATE',registroId:c.id,datos:JSON.stringify({
        operacion:'COBRO_FIADO_V2',huella:ref,origen:'ENTREGA_RUTA',pedidoEntregadoId:b.id,recibidoPorId:pago.recibidoPorId,
        resultado:{referencia:ref,clienteId:c.id,montoRecibido:1,montoAplicado:1,montoSobrante:0,pagosAplicados:[{pedidoId:a.id,numero:a.numero,montoAplicado:1}]}
      })}})
    }
    const t=performance.now()
    const resultado=await leerCandidatosConciliacion865(db,fb.id)
    console.info('QA candidatos, 50 trazas pertinentes: '+Math.round(performance.now()-t)+' ms')
    expect(resultado.estado).toBe('LECTURA')
    if(resultado.estado!=='LECTURA')throw new Error(JSON.stringify(resultado))
    expect(resultado.candidatos).toHaveLength(50)
    await db.pago.create({data:{pedidoId:a.id,monto:1,metodo:'EFECTIVO',confirmacion:'CONFIRMADO',recibidoPorId:pago.recibidoPorId,offlineId:randomUUID()}})
    expect(await leerCandidatosConciliacion865(db,fb.id)).toEqual({estado:'ACOTAR_PERIODO'})
  })
  it('revisión administrativa enlaza archivos reales al acto, un reintento conserva una sola conciliación', async () => {
    const { c, a, b, fb, pago, ra, admin } = await prepararPreview()
    const { leerRevision865, confirmarRevision865, versionRevision865 } = await import('../../fiado-conciliacion-revision-865')
    const { evidenciaConciliacionSchema865 } = await import('../../fiado-conciliacion-soportes-865')
    const doc = (ref:string) => ({ referencia:ref, base64:Buffer.from('%PDF-1.4\n% QA archivo sintético ' + ref + '\n%%EOF').toString('base64') })
    const key = randomUUID()
    const entrada = evidenciaConciliacionSchema865.parse({
      facturaDestinoId:fb.id,pagoR2Id:pago.id,receptorR1Id:ra.id,fechaR1:'2026-12-01T15:00:00-05:00',
      metodoR1:'EFECTIVO',montoR1Centavos:2300000,reciboR1:doc('R1-'+key),cajaR1:doc('CAJA-'+key),intencionR2:doc('R2-'+key),
      revisionAdministrativa:true,
    })
    const previo = await db.fiadoConciliacionSoporte.count()
    const revision = await leerRevision865(db,admin.id,entrada)
    expect(revision.preview.estado).toBe('PREVIEW')
    if (revision.preview.estado !== 'PREVIEW') throw Error('preview inválido')
    const version = revision.preview.version
    const ligada = versionRevision865(admin.id,version,revision.soportes)
    expect(await db.fiadoConciliacionSoporte.count()).toBe(previo)
    const adulterada = {...entrada,cajaR1:doc('otro-'+key)}
    await expect(confirmarRevision865(db,admin.id,adulterada,version,ligada,key)).rejects.toThrow('CONCILIACION_865_VERSION_OBSOLETA')
    const resultado=await confirmarRevision865(db,admin.id,entrada,version,ligada,key)
    expect(resultado).toMatchObject({deduped:false,ingresoNuevoCentavos:0,montoCentavos:2300000})
    expect(await confirmarRevision865(db,admin.id,entrada,version,ligada,key)).toMatchObject({deduped:true,conciliacionId:resultado.conciliacionId})
    const soportes = await db.fiadoConciliacionSoporte.findMany({where:{conciliacionId:resultado.conciliacionId}})
    expect(soportes).toHaveLength(3)
    for(const soporte of soportes) {
      expect(createHash('sha256').update(soporte.contenido).digest('hex')).toBe(soporte.sha256)
    }
    await expect(db.fiadoConciliacionSoporte.update({where:{id:soportes[0].id},data:{referencia:'mutada'}})).rejects.toThrow('FIADO_CONCILIACION_SOPORTE_INMUTABLE')
    const destino = await db.pedido.findUniqueOrThrow({where:{id:b.id}})
    expect(destino.clienteId).toBe(c.id)
    expect(destino.saldo.toNumber()).toBe(0)
    expect(await db.pedido.findUniqueOrThrow({where:{id:a.id}})).toMatchObject({saldo:a.saldo})
  })
  it('rechaza reutilizar el archivo R1 en otra conciliación y revierte todo el segundo acto', async () => {
    const { leerRevision865, confirmarRevision865, versionRevision865 } = await import('../../fiado-conciliacion-revision-865')
    const { evidenciaConciliacionSchema865 } = await import('../../fiado-conciliacion-soportes-865')
    const doc=(ref:string)=>({referencia:ref,base64:Buffer.from('%PDF-1.4\n% QA archivo '+ref+'\n%%EOF').toString('base64')})
    const mismo=doc('R1-unico-'+randomUUID())
    const preparar = async () => {
      const f=await prepararPreview()
      const k=randomUUID()
      const e=evidenciaConciliacionSchema865.parse({facturaDestinoId:f.fb.id,pagoR2Id:f.pago.id,receptorR1Id:f.ra.id,fechaR1:'2026-12-01T15:00:00-05:00',metodoR1:'EFECTIVO',montoR1Centavos:2300000,
        reciboR1:{...mismo,referencia:'R1-'+k},cajaR1:doc('CAJA-'+k),intencionR2:doc('R2-'+k),revisionAdministrativa:true})
      const r=await leerRevision865(db,f.admin.id,e)
      if(r.preview.estado!=='PREVIEW')throw new Error(JSON.stringify(r.preview))
      const v=r.preview.version, l=versionRevision865(f.admin.id,v,r.soportes)
      return {f, ejecutar:()=>confirmarRevision865(db,f.admin.id,e,v,l,k)}
    }
    const primero=await preparar(); const segundo=await preparar()
    await primero.ejecutar()
    const conteos=()=>Promise.all([db.fiadoConciliacion.count(),db.fiadoConciliacionSoporte.count(),db.pago.count(),db.regularizacion.count(),db.responsibilityCase.count(),db.receivableEntry.count()])
    const antes=await conteos()
    await expect(segundo.ejecutar()).rejects.toThrow('CONCILIACION_865_CONFLICTO')
    expect(await conteos()).toEqual(antes)
    expect((await db.factura.findUniqueOrThrow({where:{id:segundo.f.fb.id}})).saldo.toNumber()).toBe(23000)
  })
  it('handlers reales #865: solo ADMIN activo; estado exacto, sin campos de autoridad ni bytes en respuestas', async () => {
    const { fa, fb, pago, ra, admin } = await prepararPreview()
    const { POST, GET } = await import('@/app/api/cartera/conciliaciones/route')
    const { GET: candidatos } = await import('@/app/api/cartera/conciliaciones/candidatos/route')
    const key=randomUUID()
    const doc=(ref:string)=>({referencia:ref,base64:Buffer.from('%PDF-1.4\n% QA sintético '+ref+'\n%%EOF').toString('base64')})
    const evidencia={facturaDestinoId:fb.id,pagoR2Id:pago.id,receptorR1Id:ra.id,fechaR1:'2026-12-01T15:00:00-05:00',
      metodoR1:'EFECTIVO',montoR1Centavos:2300000,reciboR1:doc('R1-'+key),cajaR1:doc('CAJA-'+key),intencionR2:doc('R2-'+key),revisionAdministrativa:true}
    const post=(body:unknown)=>POST(new NextRequest('http://localhost/api/cartera/conciliaciones',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}))
    const get=()=>GET(new NextRequest('http://localhost/api/cartera/conciliaciones?requestKey='+key))
    auth865.mockResolvedValue(null)
    expect((await post({accion:'PREVIEW',evidencia})).status).toBe(401)
    auth865.mockResolvedValue({user:{id:admin.id,role:'ASISTENTE'}})
    expect((await post({accion:'PREVIEW',evidencia})).status).toBe(403)
    auth865.mockResolvedValue({user:{id:admin.id,role:'ADMIN'}})
    const listado=await candidatos(new NextRequest('http://localhost/api/cartera/conciliaciones/candidatos?facturaDestinoId='+fb.id))
    expect(listado.status).toBe(200)
    expect((await listado.json()).resultado.candidatos).toMatchObject([{pagoId:pago.id}])
    expect((await post({accion:'PREVIEW',evidencia:{...evidencia,actorId:admin.id}})).status).toBe(400)
    expect((await post({accion:'PREVIEW',evidencia:{...evidencia,revisionAdministrativa:false}})).status).toBe(400)
    expect((await post({accion:'PREVIEW',evidencia:{...evidencia,cajaR1:evidencia.reciboR1}})).status).toBe(400)
    expect((await post({accion:'PREVIEW',evidencia:{...evidencia,reciboR1:{...evidencia.reciboR1,base64:'not-a-pdf'}}})).status).toBe(400)
    expect((await POST(new NextRequest('http://localhost/api/cartera/conciliaciones',{method:'POST',body:'{' }))).status).toBe(400)
    expect((await POST(new NextRequest('http://localhost/api/cartera/conciliaciones',{method:'POST',body:'x'.repeat(4000001)}))).status).toBe(413)
    const r = await post({accion:'PREVIEW',evidencia})
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('private, no-store')
    const previa=await r.json()
    expect(JSON.stringify(previa)).not.toContain(evidencia.reciboR1.base64)
    expect(previa.resultado.estado).toBe('PREVIEW')
    const confirmar={accion:'CONFIRMAR',evidencia,requestKey:key,versionPropuesta:previa.resultado.versionPropuesta,versionRevision:previa.resultado.versionRevision}
    expect((await post({...confirmar,autorizadoPorId:admin.id})).status).toBe(400)
    const guardado=await post(confirmar)
    expect(guardado.status).toBe(200)
    const res=await guardado.json()
    expect(res.resultado).toMatchObject({deduped:false,ingresoNuevoCentavos:0})
    expect((await (await get()).json()).resultado).toMatchObject({estado:'REGISTRADA',conciliacionId:res.resultado.conciliacionId})
    expect((await (await post(confirmar)).json()).resultado).toMatchObject({deduped:true,conciliacionId:res.resultado.conciliacionId})
    const { GET: revisarLegado } = await import('@/app/api/responsabilidades/route')
    const { POST: resolverLegado } = await import('@/app/api/responsabilidades/[id]/resolver/route')
    const casoId=res.resultado.casoId
    const listaLegado=()=>revisarLegado(new NextRequest('http://localhost/api/responsabilidades'))
    const casoNormal=await db.responsibilityCase.create({data:{tipo:'FALTANTE_CAJA',montoEstimado:100,descripcion:'QA caso ordinario',trabajadorId:ra.id}})
    const listaAnterior=await listaLegado()
    expect(listaAnterior.status).toBe(200)
    const listaDatos=await listaAnterior.json()
    expect(listaDatos.casos.map((c:{id:string})=>c.id)).toContain(casoNormal.id)
    expect(listaDatos.casos.map((c:{id:string})=>c.id)).not.toContain(casoId)
    const resolverRequest=()=>resolverLegado(new NextRequest('http://localhost/api/responsabilidades/'+casoId+'/resolver',{method:'POST',body:JSON.stringify({resolucion:'CON_CARGO',autorizadoPorId:admin.id})}),{params:Promise.resolve({id:casoId})})
    expect((await resolverRequest()).status).toBe(409)
    const { GET: historial } = await import('@/app/api/cartera/conciliaciones/historial/route')
    const { GET: descargar } = await import('@/app/api/cartera/conciliaciones/soportes/[id]/route')
    const historialReq=()=>new NextRequest('http://localhost/api/cartera/conciliaciones/historial')
    const soporte=await db.fiadoConciliacionSoporte.findFirstOrThrow({where:{conciliacionId:res.resultado.conciliacionId,tipo:'RECIBO_R1'}})
    const descarga=()=>descargar(new NextRequest('http://localhost/api/cartera/conciliaciones/soportes/'+soporte.id),{params:Promise.resolve({id:soporte.id})})
    const listadoPrivado=await historial(historialReq())
    expect(listadoPrivado.status).toBe(200)
    const texto=await listadoPrivado.text()
    expect(texto).toContain(soporte.id)
    expect(texto).not.toContain('contenido')
    expect(texto).not.toContain(evidencia.reciboR1.base64)
    const descargado=await descarga()
    expect(descargado.status).toBe(200)
    expect(descargado.headers.get('content-disposition')).toContain('attachment')
    expect(descargado.headers.get('cache-control')).toBe('private, no-store')
    expect(Buffer.from(await descargado.arrayBuffer()).toString('base64')).toBe(evidencia.reciboR1.base64)
    const { GET: leerFactura } = await import('@/app/api/facturas/[id]/route')
    const consultaFactura=(id:string)=>leerFactura(new NextRequest('http://localhost/api/facturas/'+id),{params:Promise.resolve({id})})
    const faAdmin=await (await consultaFactura(fa.id)).json()
    expect(faAdmin.factura.conciliacionVista).toMatchObject({estado:'CONCILIADO',efectivo:{totalNeto:23000,filas:[{monto:23000}]},interno:{recibos:expect.arrayContaining([expect.objectContaining({clave:pago.id,corregir:null})]),movimientos:[{sentido:'SALIDA',monto:23000}]}})
    expect(faAdmin.historialPagos).toBeNull()
    const fbAdmin=await (await consultaFactura(fb.id)).json()
    expect(fbAdmin.factura.conciliacionVista).toMatchObject({estado:'CONCILIADO',efectivo:{totalNeto:23000,filas:[{monto:23000}]},interno:{recibos:[],movimientos:[{sentido:'ENTRADA',monto:23000}]}})
    const asist=await db.user.create({data:{username:'qa-asist-'+key,password:'NO-LOGIN',rol:'ASISTENTE'}})
    auth865.mockResolvedValue({user:{id:asist.id,role:'ASISTENTE'}})
    expect((await resolverRequest()).status).toBe(409)
    expect((await (await listaLegado()).json()).casos.map((c:{id:string})=>c.id)).not.toContain(casoId)
    const faAsist=await (await consultaFactura(fa.id)).json()
    expect(faAsist.factura.conciliacionVista).toMatchObject({estado:'CONCILIADO',efectivo:{totalNeto:23000,filas:[{monto:23000}]}})
    expect(faAsist.factura.conciliacionVista.interno).toBeUndefined()
    expect(faAsist.historialPagos).toBeNull()
    expect(faAsist.factura.abonos).toEqual([])
    expect(JSON.stringify(faAsist)).not.toContain(pago.id)
    const { pagosConciliadosCliente865, historialConciliadoInterno865 } = await import('../../factura-impresion')
    const f={moneda:(n:number)=>'$'+n,fecha:(s:string)=>s,fechaHora:(s:string)=>s}
    const pdf=pagosConciliadosCliente865(faAdmin.factura.conciliacionVista.efectivo,23000,f)
    expect(pdf).toContain('Total pagado')
    expect(pdf.match(/\$23000/g)).toHaveLength(2)
    expect(pdf).not.toContain('Reasignaciones')
    expect(pdf).not.toContain(pago.id)
    const interno=historialConciliadoInterno865({facturaNumero:fa.numero,clienteNombre:'QA'},faAdmin.factura.conciliacionVista.efectivo,faAdmin.factura.conciliacionVista.interno,f,'hoy')
    expect(interno).toContain('Aplicado a otra factura')
    expect(interno).toContain('−$23000')
    expect((await historial(historialReq())).status).toBe(403)
    expect((await descarga()).status).toBe(403)
    const contador=await db.user.create({data:{username:'qa-contador-'+key,password:'NO-LOGIN',rol:'CONTADOR'}})
    auth865.mockResolvedValue({user:{id:contador.id,role:'CONTADOR'}})
    expect((await historial(historialReq())).status).toBe(200)
    expect((await descarga()).status).toBe(200)
    expect((await post({accion:'PREVIEW',evidencia})).status).toBe(403)
    await db.user.update({where:{id:contador.id},data:{activo:false}})
    expect((await descarga()).status).toBe(403)
    const otro=await db.user.create({data:{username:'qa-admin-'+key,password:'NO-LOGIN',rol:'ADMIN'}})
    auth865.mockResolvedValue({user:{id:otro.id,role:'ADMIN'}})
    expect((await (await get()).json()).resultado).toEqual({estado:'NO_ENCONTRADA'})
    await db.user.update({where:{id:otro.id},data:{activo:false}})
    expect((await get()).status).toBe(403)
  })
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
  it('la conciliación histórica no inmoviliza las entregas parciales que aún deben completarse', async () => {
    const { leerPreviewConciliacion865, solicitud, b, fb }=await prepararPreview()
    const { leerCandidatosConciliacion865 }=await import('../../fiado-conciliacion-candidatos-865')
    await db.pedido.update({where:{id:b.id},data:{estadoEntrega:'PENDIENTE'}})
    expect(await leerCandidatosConciliacion865(db,fb.id)).toMatchObject({estado:'REQUIERE_REVISION',motivo:'ENTREGA_PENDIENTE'})
    expect(await leerPreviewConciliacion865(db,solicitud)).toMatchObject({estado:'REQUIERE_REVISION',motivo:'ENTREGA_PENDIENTE'})
  })
  it('la base no permite inmovilizar una entrega pendiente con un acto de conciliación', async () => {
    const {input,b}=await fixture()
    await db.pedido.update({where:{id:b.id},data:{estadoEntrega:'PENDIENTE'}})
    await expect(db.fiadoConciliacion.create({data:input})).rejects.toThrow('FIADO_CONCILIACION_865_NEXO_INVALIDO')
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
  it('B3 real → C1 autoriza exactamente una deuda sin volver a aplicar el recibo ni tocar la cartera', async () => {
    const { assertC1Lab }=await import('./fiado-c1-lab-guard')
    await assertC1Lab(db)
    const { confirmarConciliacion865 }=await import('../../fiado-conciliacion-command-865')
    const { leerPropuestaCargoHistorico865, executeFiadoHistoricalChargeForTests865, leerEstadoCargoHistorico865 }=await import('../../fiado-cargo-historico-865')
    const { leerPreviewConciliacion865, solicitud, soportes, a, b, ra, admin, fa, fb }=await prepararPreview()
    const preview=await leerPreviewConciliacion865(db,solicitud)
    if(preview.estado!=='PREVIEW')throw new Error('Fixture B no conciliable')
    const acto=await confirmarConciliacion865(db,{solicitud,soportes,version:preview.version,requestKey:randomUUID(),
      actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()})
    class RollbackC1 extends Error {}
    try {
      await db.$transaction(async tx=>{
        const estado=()=>Promise.all([
          tx.pedido.findMany({where:{id:{in:[a.id,b.id]}},orderBy:{id:'asc'}}),
          tx.factura.findMany({where:{id:{in:[fa.id,fb.id]}},orderBy:{id:'asc'}}),
          tx.pago.findMany({where:{pedidoId:{in:[a.id,b.id]}},orderBy:{id:'asc'}}),
          tx.receivableEntry.count(),tx.entregaEncargadoItem.count(),tx.cierreDia.count(),tx.gasto.count(),tx.fiadoTraslado.count(),
        ])
        const antes=await estado()
        const propuesta=await leerPropuestaCargoHistorico865(tx,acto.conciliacionId)
        expect(propuesta).toMatchObject({trabajadorId:ra.id,trabajadorActivo:false,montoCentavos:2300000})
        await tx.$executeRawUnsafe('ALTER TABLE "FiadoCargoHistorico" DROP CONSTRAINT chk_865_cargo_historico_inactivo')
        const cargo=await executeFiadoHistoricalChargeForTests865({$transaction: fn=>fn(tx)},{
          conciliacionId:acto.conciliacionId,actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID(),
          requestKey:randomUUID(),motivo:'QA cargo posterior independiente',version:propuesta.version,montoCentavos:propuesta.montoCentavos,
        })
        expect(await leerEstadoCargoHistorico865(tx,cargo.cargoId)).toMatchObject({principal:2300000,pendiente:2300000,recuperado:0})
        expect(await tx.deudaTrabajador.count({where:{trabajadorId:ra.id}})).toBe(1)
        expect(await estado()).toEqual(antes)
        await tx.$executeRawUnsafe('SET CONSTRAINTS trg_865_cargo_historico_completo IMMEDIATE')
        throw new RollbackC1()
      },{timeout:30000})
    } catch(e) { if(!(e instanceof RollbackC1))throw e }
  })
  it('una sola confirmación materializa R1/R2, crea faltante abierto, preserva caja y cierres, y es idempotente concurrente', async () => {
    const { confirmarConciliacion865 } = await import('../../fiado-conciliacion-command-865')
    const { leerCobrosPeriodo } = await import('../../cobros-periodo')
    const { REGLAS, PARAMETROS_POR_DEFECTO } = await import('../../integridad/reglas')
    const { leerFiadoAlCorte } = await import('../../fiado-al-corte-db')
    const { leerPreviewConciliacion865, solicitud,soportes,a,b,ra,admin,fa,fb,pago }=await prepararPreview()
    await db.pedido.update({where:{id:a.id},data:{canal:'DOMICILIO',estado:'ENTREGADO',entregadoPorId:ra.id,cPacaAguaPed:10,cPacaAguaEnt:10}})
    const {leerFuentesComisionRepartidor}=await import('../../comision-repartidor')
    const {leerCobrosPostCierre}=await import('../../cobros-post-cierre')
    const comisionR1=()=>leerFuentesComisionRepartidor(db,ra.id,new Date('2026-12-01T05:00:00Z'),new Date('2026-12-02T04:59:59.999Z'))
    const pendienteR1=()=>leerCobrosPostCierre(db,{horaCierre:new Date('2026-12-01T19:00:00Z'),finDia:new Date('2026-12-02T05:00:00Z')})
    const pendienteHoy=()=>leerCobrosPostCierre(db,{horaCierre:new Date('2026-12-23T05:00:00Z'),finDia:new Date('2026-12-24T05:00:00Z')})
    const cajaR1=()=>leerCobrosPeriodo(db,new Date('2026-12-01T05:00:00Z'),new Date('2026-12-02T05:00:00Z'))
    const [fuentesAntes,pendienteAntes,pendienteHoyAntes,cajaR1Antes]=await Promise.all([comisionR1(),pendienteR1(),pendienteHoy(),cajaR1()])
    expect(fuentesAntes.fuentes.length).toBeGreaterThan(0)
    const previo=await leerPreviewConciliacion865(db,solicitud)
    if(previo.estado!=='PREVIEW')throw new Error(JSON.stringify(previo))
    const request = { solicitud,soportes,version:previo.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID() }
    const fecha=new Date('2026-12-02T05:00:00Z')
    const cierre=await db.cierreDia.upsert({where:{fecha},update:{},create:{fecha,efectivo:23000,cobrado:23000,totalVentas:46000,fiado:23000,horaCierre:new Date('2026-12-03T02:00:00Z')}})
    const corte=new Date('2026-12-03T05:00:00Z')
    const cierreAnterior=await db.cierreDia.upsert({where:{fecha:new Date('2026-12-01T05:00:00Z')},update:{},create:{fecha:new Date('2026-12-01T05:00:00Z'),fiado:23000,horaCierre:new Date('2026-12-02T02:00:00Z')}})
    const alCorteIntermedio=()=>leerFiadoAlCorte(db,fecha,{id:{in:[a.id,b.id]}})
    const antesIntermedio=await alCorteIntermedio()
    expect(antesIntermedio.find(f=>f.pedidoId===a.id)).toMatchObject({pagadoNetoCentavos:0,exigibleCentavos:2300000})
    const caja=()=>leerCobrosPeriodo(db,fecha,corte)
    const cajaHoy=()=>leerCobrosPeriodo(db,new Date('2026-12-23T05:00:00Z'),new Date('2026-12-24T05:00:00Z'))
    const [cajaAntes,hoyAntes]=await Promise.all([caja(),cajaHoy()])
    const antes=await Promise.all([db.deudaTrabajador.count(), db.abono.count(), db.pago.count(), db.regularizacion.count()])
    const ambos=await Promise.all([confirmarConciliacion865(db,request),confirmarConciliacion865(db,request)])
    expect(ambos.map(x=>x.deduped).sort()).toEqual([false,true])
    expect(ambos[0].conciliacionId).toBe(ambos[1].conciliacionId)
    expect(ambos[0]).toMatchObject({montoCentavos:2300000,ingresoNuevoCentavos:0})
    const evento=await db.fiadoConciliacion.findUniqueOrThrow({where:{id:ambos[0].conciliacionId},include:{pagoR1:true,caso:true}})
    expect(evento.pagoR1).toMatchObject({pedidoId:a.id,recibidoPorId:ra.id,regularizacionId:expect.any(String)})
    expect(evento.caso).toMatchObject({tipo:'FALTANTE_CAJA',estado:'ABIERTA',trabajadorId:ra.id,hechoEconomicoId:null,autorizadoPorId:null})
    expect(await db.trabajador.findUnique({where:{id:ra.id}})).toMatchObject({activo:false})
    expect(await db.pago.findUnique({where:{id:pago.id}})).toEqual(pago)
    const saldos=await db.pedido.findMany({where:{id:{in:[a.id,b.id]}},select:{saldo:true,totalPagado:true,estadoPago:true},orderBy:{id:'asc'}})
    expect(saldos.map(p=>[Number(p.saldo),Number(p.totalPagado),p.estadoPago])).toEqual([[0,23000,'PAGADO'],[0,23000,'PAGADO']])
    const facturas=await db.factura.findMany({where:{id:{in:[fa.id,fb.id]}},select:{saldo:true,montoPagado:true,estado:true}})
    expect(facturas.map(f=>[Number(f.saldo),Number(f.montoPagado),f.estado])).toEqual([[0,23000,'PAGADA'],[0,23000,'PAGADA']])
    const { armarHistorialPagos } = await import('../../factura-historial-pagos')
    const { leerReaplicacionesFactura865 } = await import('../../factura-reaplicaciones-865-db')
    const proyecciones=await db.$transaction(async tx=>{
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      return Promise.all([fa.id,fb.id].map(async id=>{
        const f=await tx.factura.findUniqueOrThrow({where:{id},select:{pedidoId:true,montoPagado:true}})
        const pagos=await tx.pago.findMany({where:{pedidoId:f.pedidoId}})
        const h=armarHistorialPagos(pagos,[])
        return leerReaplicacionesFactura865(tx,id,h,Math.round(Number(f.montoPagado)*100))
      }))
    },{isolationLevel:'RepeatableRead'})
    expect(proyecciones).toEqual([
      expect.objectContaining({estado:'CONCILIADO',totalNeto:23000,recibos:expect.arrayContaining([expect.objectContaining({clave:pago.id,corregir:null})]),filasCliente:[expect.objectContaining({tipo:'RECONOCIDO',monto:23000})]}),
      expect.objectContaining({estado:'CONCILIADO',totalNeto:23000,recibos:[],filasCliente:[expect.objectContaining({tipo:'APLICADO',monto:23000})]}),
    ])

    expect(await db.cierreDia.findUnique({where:{id:cierre.id}})).toEqual(cierre)
    expect(await caja()).toEqual(cajaAntes); expect(await cajaHoy()).toEqual(hoyAntes)
    expect(await cajaR1()).toEqual(cajaR1Antes)
    expect(await pendienteR1()).toEqual(pendienteAntes)
    expect(await pendienteHoy()).toEqual(pendienteHoyAntes)
    expect(await comisionR1()).toEqual(fuentesAntes)
    expect(await Promise.all([db.deudaTrabajador.count(),db.abono.count(),db.pago.count(),db.regularizacion.count()])).toEqual([antes[0],antes[1],antes[2]+1,antes[3]+1])
    const v2=REGLAS.find(r=>r.id==='V2')!
    const hallazgos=await db.$queryRaw<Array<{ref:string}>>(v2.consulta(PARAMETROS_POR_DEFECTO))
    expect(hallazgos.filter(h=>[a.id,b.id].includes(h.ref))).toEqual([])
    // R1 se acredita en la fecha real; R2 no existía aún. El corte
    // reconstruido cambia sin reescribir el cierre registrado original.
    const intermedio=await alCorteIntermedio()
    expect(intermedio.find(f=>f.pedidoId===a.id)).toMatchObject({pagadoNetoCentavos:2300000,exigibleCentavos:0})
    expect(intermedio.find(f=>f.pedidoId===b.id)).toMatchObject({existia:false,pagadoNetoCentavos:0,exigibleCentavos:0})
    expect(await db.cierreDia.findUnique({where:{id:cierreAnterior.id}})).toEqual(cierreAnterior)
    auth865.mockResolvedValue({user:{id:admin.id,role:'ADMIN'}})
    const {GET:statsGET}=await import('@/app/api/clientes/[id]/stats/route')
    const stats=await statsGET(new NextRequest('http://localhost/api/test'),{params:Promise.resolve({id:a.clienteId})})
    expect(stats.status).toBe(200)
    expect((await stats.json()).stats).toMatchObject({totalPagado:46000,diasPromedioPago:0,metodosPago:[{metodo:'EFECTIVO',count:2,total:46000}]})
    const fiado=await leerFiadoAlCorte(db,corte,{id:{in:[a.id,b.id]}})
    expect(fiado.map(f=>[f.pagadoNetoCentavos,f.exigibleCentavos])).toEqual([[2300000,0],[2300000,0]])
    await expect(confirmarConciliacion865(db,{...request,autorizacionRef:randomUUID()})).rejects.toThrow('CONCILIACION_865_CONFLICTO')
    await expect(confirmarConciliacion865(db,{...request,requestKey:randomUUID(),autorizacionRef:randomUUID()})).rejects.toThrow('CONCILIACION_865_VERSION_OBSOLETA')
  })
  it('reportes de ventas por fecha del pedido y método conservan las asignaciones efectivas; caja no recibe R1', async () => {
    const { leerPreviewConciliacion865, solicitud: original, soportes, admin, a:pedidoA }=await prepararPreview()
    const solicitud={...original,reciboR1:{...original.reciboR1,metodo:'NEQUI' as const}}
    const { confirmarConciliacion865 }=await import('../../fiado-conciliacion-command-865')
    const { leerCobrosPeriodo }=await import('../../cobros-periodo')
    const { GET }=await import('@/app/api/reportes/ventas/route')
    auth865.mockResolvedValue({user:{id:admin.id,role:'ADMIN'}})
    const reporte=async(dia:string)=>{
      const r=await GET(new NextRequest('http://localhost/api/reportes/ventas?start='+dia+'&end='+dia))
      expect(r.status).toBe(200)
      return (await r.json()).resumen as {totalPagado:number;porMetodoPago:Record<string,number>}
    }
    const cajaR1=()=>leerCobrosPeriodo(db,new Date('2026-12-01T05:00:00Z'),new Date('2026-12-02T05:00:00Z'))
    const cajaR2=()=>leerCobrosPeriodo(db,new Date('2026-12-02T05:00:00Z'),new Date('2026-12-03T05:00:00Z'))
    const { leerCobrosRegistradosPedidosPeriodo }=await import('../../reporte-ventas-pagos')
    const registradoA=()=>leerCobrosRegistradosPedidosPeriodo(db,{gte:new Date('2026-12-01T05:00:00Z'),lt:new Date('2026-12-02T05:00:00Z')})
    const registradoB=()=>leerCobrosRegistradosPedidosPeriodo(db,{gte:new Date('2026-12-02T05:00:00Z'),lt:new Date('2026-12-03T05:00:00Z')})
    // N1: conservar los lotes ajenos de registro histórico que antes
    // pertenecían al reporte de ventas (no alterar la semántica de caja).
    const registradoAntes=await registradoA()
    const otroLote=await db.regularizacion.create({data:{lote:'QA-otro-lote:'+randomUUID(),motivo:'QA registro ajeno a 865',autorizadoPorId:admin.id,ejecutadoPorId:admin.id}})
    const otroPedido=await db.pedido.create({data:{clienteId:pedidoA.clienteId,total:1000,totalPagado:1000,saldo:0,estadoEntrega:'ENTREGADO',estadoPago:'PAGADO',fecha:new Date('2026-12-01T18:00:00Z')}})
    await db.pago.create({data:{pedidoId:otroPedido.id,metodo:'NEQUI',monto:1000,regularizacionId:otroLote.id,ocurridoAt:new Date('2026-12-01T18:00:00Z'),confirmacion:'CONFIRMADO'}})
    expect(await registradoA()).toBe(registradoAntes+1000)
    const {startOfDayBogota}=await import('../../dates')
    const {leerCobrosPostCierre}=await import('../../cobros-post-cierre')
    const inicioHoy=startOfDayBogota(),finHoy=new Date(+inicioHoy+86400000)
    const cajaHoy=()=>leerCobrosPeriodo(db,inicioHoy,finHoy)
    const pendienteHoy=()=>leerCobrosPostCierre(db,{horaCierre:inicioHoy,finDia:finHoy})
    const [digitalHoyAntes,pendienteDigitalAntes]=await Promise.all([cajaHoy(),pendienteHoy()])
    const antes=await Promise.all([reporte('2026-12-01'),reporte('2026-12-02'),cajaR1(),cajaR2(),registradoA(),registradoB()])
    const preview=await leerPreviewConciliacion865(db,solicitud)
    if(preview.estado!=='PREVIEW')throw new Error(JSON.stringify(preview))
    await confirmarConciliacion865(db,{solicitud,soportes,version:preview.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()})
    const [a,b,c1,c2]=await Promise.all([reporte('2026-12-01'),reporte('2026-12-02'),cajaR1(),cajaR2()])
    expect(c1).toEqual(antes[2]);expect(c2).toEqual(antes[3])
    expect(await cajaHoy()).toEqual(digitalHoyAntes);expect(await pendienteHoy()).toEqual(pendienteDigitalAntes)
    expect(await registradoA()).toBe(antes[4]);expect(await registradoB()).toBe(antes[5])
    const delta=(x:typeof a,y:typeof a,k:string)=>(x.porMetodoPago[k]??0)-(y.porMetodoPago[k]??0)
    expect([a.totalPagado-antes[0].totalPagado,b.totalPagado-antes[1].totalPagado]).toEqual([0,23000])
    expect([delta(a,antes[0],'EFECTIVO'),delta(a,antes[0],'NEQUI'),delta(b,antes[1],'EFECTIVO')]).toEqual([-23000,23000,23000])
    const { GET: leerPedido }=await import('@/app/api/pedidos/[id]/route')
    const evento=await db.fiadoConciliacion.findUniqueOrThrow({where:{pagoR2Id:solicitud.pagoR2Id},include:{facturaOrigen:true,facturaDestino:true}})
    const ver=async(id:string)=>{
      const r=await leerPedido(new NextRequest('http://localhost/api/pedidos/'+id),{params:Promise.resolve({id})})
      expect(r.status).toBe(200)
      return (await r.json()).pedido
    }
    const vistaA=await ver(evento.facturaOrigen.pedidoId),vistaB=await ver(evento.facturaDestino.pedidoId)
    expect(vistaA.pagosAplicados).toMatchObject({estado:'CONCILIADO',efectivo:{totalNeto:23000,filas:[{metodo:'NEQUI',monto:23000}]}})
    expect(vistaB.pagosAplicados).toMatchObject({estado:'CONCILIADO',efectivo:{totalNeto:23000,filas:[{metodo:'EFECTIVO',monto:23000}]}})
    expect(vistaA.pagosDetalle).toEqual([]);expect(vistaB.pagosDetalle).toEqual([])
    expect(vistaA.pagos).toEqual([{metodo:'NEQUI',monto:23000}]);expect(vistaB.pagos).toEqual([{metodo:'EFECTIVO',monto:23000}])
    const {leerCandidatosConciliacion865}=await import('../../fiado-conciliacion-candidatos-865')
    expect(await leerCandidatosConciliacion865(db,evento.facturaDestinoId)).toEqual({estado:'REQUIERE_REVISION',motivo:'RECIBO_REUTILIZADO'})

  })
  it('protege el ítem de entrega de R2 y su encabezado sin bloquear otra entrega normal', async () => {
    const {leerPreviewConciliacion865,solicitud,soportes,pago,admin}=await prepararPreview()
    const {confirmarConciliacion865}=await import('../../fiado-conciliacion-command-865')
    const previo=await leerPreviewConciliacion865(db,solicitud)
    if(previo.estado!=='PREVIEW')throw new Error(JSON.stringify(previo))
    const item=await db.entregaEncargadoItem.findUniqueOrThrow({where:{pagoId:pago.id}})
    await confirmarConciliacion865(db,{solicitud,soportes,version:previo.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()})
    await expect(db.entregaEncargadoItem.update({where:{id:item.id},data:{monto:1}})).rejects.toThrow('La entrega al encargado se conserva')
    await expect(db.entregaEncargadoItem.delete({where:{id:item.id}})).rejects.toThrow('La entrega al encargado se conserva')
    await expect(db.entregaEncargado.update({where:{id:item.entregaId},data:{fecha:new Date('2026-12-20T00:00:00Z'),total:1}})).rejects.toThrow('La entrega al encargado se conserva')
    const normal=await prepararPreview()
    const otro=await db.entregaEncargadoItem.findUniqueOrThrow({where:{pagoId:normal.pago.id}})
    // #1222: una entrega ordinaria ya registrada tampoco se edita.
    expect(otro.monto.toNumber()).toBe(23000)
    await expect(db.entregaEncargado.update({where:{id:otro.entregaId},data:{total:22000}})).rejects.toThrow('La entrega al encargado se conserva')
  })
  it.each([[3000000,2300000,700000,0],[1500000,1500000,0,800000]])('persiste el remanente sin reconocerlo automáticamente: R1=%s',async(monto,aplicado,restoR1,restoR2)=>{
    const {leerPreviewConciliacion865,solicitud:original,soportes,b,admin}=await prepararPreview()
    const solicitud={...original,reciboR1:{...original.reciboR1,montoCentavos:monto}}
    const {confirmarConciliacion865}=await import('../../fiado-conciliacion-command-865')
    const previo=await leerPreviewConciliacion865(db,solicitud)
    if(previo.estado!=='PREVIEW')throw new Error(JSON.stringify(previo))
    const request={solicitud,soportes,version:previo.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()}
    const salida=await confirmarConciliacion865(db,request)
    expect(salida).toMatchObject({montoCentavos:aplicado,pendienteRevisionR1Centavos:restoR1,pendienteRevisionR2Centavos:restoR2,ingresoNuevoCentavos:0})
    expect(await confirmarConciliacion865(db,request)).toMatchObject({deduped:true,pendienteRevisionR1Centavos:restoR1,pendienteRevisionR2Centavos:restoR2})
    const evento=await db.fiadoConciliacion.findUniqueOrThrow({where:{id:salida.conciliacionId},include:{caso:true}})
    expect([evento.pendienteRevisionR1.toNumber(),evento.pendienteRevisionR2.toNumber()]).toEqual([restoR1/100,restoR2/100])
    expect(evento.caso.montoEstimado?.toNumber()).toBe(aplicado/100)
    expect(evento.caso.hechoEconomicoId).toBeNull()
    expect((await db.pedido.findUniqueOrThrow({where:{id:b.id}})).saldo.toNumber()).toBe(23000-aplicado/100)
    auth865.mockResolvedValue({user:{id:admin.id,role:'ADMIN'}})
    const {GET: estado}=await import('@/app/api/cartera/conciliaciones/route')
    const {GET: historial}=await import('@/app/api/cartera/conciliaciones/historial/route')
    const r=await estado(new NextRequest('http://localhost/api/cartera/conciliaciones?requestKey='+request.requestKey))
    expect((await r.json()).resultado).toMatchObject({estado:'REGISTRADA',pendienteRevisionR1Centavos:restoR1,pendienteRevisionR2Centavos:restoR2})
    const h=await historial(new NextRequest('http://localhost/api/cartera/conciliaciones/historial'))
    expect((await h.json()).items.find((x:{id:string})=>x.id===evento.id)).toMatchObject({pendienteRevisionR1:String(restoR1/100),pendienteRevisionR2:String(restoR2/100)})
  })
  it('un cobro posterior y su corrección no duplican la conciliación ni generan falsos hallazgos',async()=>{
    const {leerPreviewConciliacion865,solicitud:original,soportes,a,b,c,fa,fb,pago,admin}=await prepararPreview()
    await db.pedido.updateMany({where:{id:{in:[a.id,b.id]}},data:{estado:'ENTREGADO'}})
    const solicitud={...original,reciboR1:{...original.reciboR1,montoCentavos:1500000}}
    const {confirmarConciliacion865}=await import('../../fiado-conciliacion-command-865')
    const {REGLAS,PARAMETROS_POR_DEFECTO}=await import('../../integridad/reglas')
    const hallazgos=async()=>{
      const encontrados=[]
      for(const r of REGLAS){
        const rows=await db.$queryRaw<Array<{ref:string;numero:number|null}>>(r.consulta(PARAMETROS_POR_DEFECTO))
        encontrados.push(...rows.filter(x=>[a.id,b.id,c.id,fa.id,fb.id,pago.id].includes(x.ref)||x.numero===a.numero||x.numero===b.numero).map(x=>r.id+':'+x.ref))
      }
      return encontrados.sort()
    }
    const antes=await hallazgos()
    const preview=await leerPreviewConciliacion865(db,solicitud)
    if(preview.estado!=='PREVIEW')throw new Error(JSON.stringify(preview))
    const acto=await confirmarConciliacion865(db,{solicitud,soportes,version:preview.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()})
    expect((await hallazgos()).filter(x=>!antes.includes(x))).toEqual([])
    auth865.mockResolvedValue({user:{id:admin.id,role:'ADMIN'},expires:'2099-01-01'})
    const {POST:cobrar}=await import('@/app/api/pedidos/pagar-fiado/route')
    const post=(body:unknown)=>new NextRequest('http://localhost/api/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const r3key=randomUUID()
    const respuesta=await cobrar(post({clienteId:c.id,negocioId:null,monto:8000,metodo:'EFECTIVO',offlineId:r3key}))
    expect({status:respuesta.status,body:await respuesta.json()}).toMatchObject({status:200,body:{pagosAplicados:[{pedidoId:b.id,montoAplicado:8000,saldoRestante:0}]}})
    const r3=await db.pago.findFirstOrThrow({where:{pedidoId:b.id,offlineId:r3key}})
    const espejo=await db.abono.findFirstOrThrow({where:{pagoOrigenId:r3.id}})
    expect((await db.factura.findUniqueOrThrow({where:{id:fb.id}})).montoPagado.toNumber()).toBe(23000)
    expect((await db.pedido.findUniqueOrThrow({where:{id:b.id}})).saldo.toNumber()).toBe(0)
    const {POST:corregir}=await import('@/app/api/cartera/abonos/[id]/corregir/route')
    const ajuste=await corregir(post({tipo:'MONTO',montoRevertido:1000,motivo:'QA ajuste de recibo posterior',correccionOfflineId:randomUUID()}),{params:Promise.resolve({id:espejo.id})})
    expect({status:ajuste.status,body:await ajuste.json()}).toMatchObject({status:201})
    const [pa,pb,fac]=await Promise.all([db.pedido.findUniqueOrThrow({where:{id:a.id}}),db.pedido.findUniqueOrThrow({where:{id:b.id}}),db.factura.findUniqueOrThrow({where:{id:fb.id}})])
    expect([pa.totalPagado.toNumber(),pa.saldo.toNumber(),pb.totalPagado.toNumber(),pb.saldo.toNumber(),fac.montoPagado.toNumber(),fac.saldo.toNumber()]).toEqual([23000,0,22000,1000,22000,1000])
    expect(await db.pago.findUnique({where:{id:pago.id}})).toEqual(pago)
    expect(await db.fiadoConciliacion.count({where:{id:acto.conciliacionId,monto:15000}})).toBe(1)
    expect((await hallazgos()).filter(x=>!antes.includes(x))).toEqual([])
    const {GET:facturaGET}=await import('@/app/api/facturas/[id]/route')
    const lectura=await facturaGET(new NextRequest('http://localhost/api/test'),{params:Promise.resolve({id:fb.id})})
    expect(lectura.status).toBe(200)
    expect((await lectura.json()).factura).toMatchObject({conciliacionVista:{estado:'CONCILIADO',efectivo:{totalNeto:22000,totalCorrecciones:1000}}})
    const {GET:statsGET}=await import('@/app/api/clientes/[id]/stats/route')
    const stats=await statsGET(new NextRequest('http://localhost/api/test'),{params:Promise.resolve({id:c.id})})
    expect(stats.status).toBe(200)
    expect((await stats.json()).stats).toMatchObject({totalPagado:45000,metodosPago:[{metodo:'EFECTIVO',count:3,total:46000}]})

  })
  it('anulación de pedido conciliado y cascada de su padre: impacto bloqueado y 409, sin cambios', async()=>{
    const {leerPreviewConciliacion865,solicitud,soportes,b,c,admin,fb}=await prepararPreview()
    const {confirmarConciliacion865}=await import('../../fiado-conciliacion-command-865')
    const preview=await leerPreviewConciliacion865(db,solicitud)
    if(preview.estado!=='PREVIEW')throw new Error(JSON.stringify(preview))
    await confirmarConciliacion865(db,{solicitud,soportes,version:preview.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()})
    const padre=await db.pedido.create({data:{clienteId:c.id,estadoEntrega:'ENTREGADO',estado:'ENTREGADO',total:1000,saldo:1000,fecha:new Date(),entregadoAt:new Date()}})
    await db.pedido.update({where:{id:b.id},data:{pedidoOrigenId:padre.id}})
    auth865.mockResolvedValue({user:{id:admin.id,role:'ADMIN'},expires:'2099-01-01'})
    const {GET:impacto}=await import('@/app/api/pedidos/[id]/anular/impacto/route')
    const {POST:anular}=await import('@/app/api/pedidos/[id]/anular/route')
    const antes=await db.pedido.findMany({where:{id:{in:[b.id,padre.id]}},orderBy:{id:'asc'}})
    for(const id of [b.id,padre.id]){
      const r=await impacto(new NextRequest('http://localhost/test'),{params:Promise.resolve({id})})
      expect(r.status).toBe(200)
      expect(await r.json()).toMatchObject({puedeAnular:false,motivoBloqueo:expect.stringContaining('conciliación histórica')})
      const post=new NextRequest('http://localhost/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({motivo:'QA pedido conciliado'})})
      // Observa el evaluador real (sin reemplazarlo). Un veto histórico no
      // necesita recorrer entregas, cierres ni comisiones dentro de la tx.
      const evaluar = vi.spyOn(await import('../../anulacion-comision'), 'evaluarAnulacion')
      try {
        const bloqueado=await anular(post,{params:Promise.resolve({id})})
        expect(bloqueado.status).toBe(409)
        expect(await bloqueado.json()).toMatchObject({error:{code:'CONCILIACION_865_PROTEGIDA'}})
        expect(evaluar.mock.calls.length).toBe(0)
      } finally {
        evaluar.mockRestore()
      }
    }
    expect(await db.pedido.findMany({where:{id:{in:[b.id,padre.id]}},orderBy:{id:'asc'}})).toEqual(antes)
    expect((await db.factura.findUniqueOrThrow({where:{id:fb.id}})).montoPagado.toNumber()).toBe(23000)
  })
  it('comando y soportes funcionan con el rol app_write real sin conceder modificación ni lectura pública', async()=>{
    const {fb,pago,ra,admin}=await prepararPreview()
    const {leerRevision865,versionRevision865}=await import('../../fiado-conciliacion-revision-865')
    const {confirmarConciliacion865}=await import('../../fiado-conciliacion-command-865')
    const key=randomUUID()
    const doc=(ref:string)=>({referencia:ref,base64:Buffer.from('%PDF-1.4\n% QA rol '+ref+'\n%%EOF').toString('base64')})
    const entrada={facturaDestinoId:fb.id,pagoR2Id:pago.id,receptorR1Id:ra.id,fechaR1:'2026-12-01T15:00:00-05:00',
      metodoR1:'EFECTIVO' as const,montoR1Centavos:2300000,reciboR1:doc('R1-'+key),cajaR1:doc('CAJA-'+key),intencionR2:doc('R2-'+key),revisionAdministrativa:true as const}
    const revision=await leerRevision865(db,admin.id,entrada)
    if(revision.preview.estado!=='PREVIEW')throw new Error(JSON.stringify(revision.preview))
    const version=revision.preview.version
    expect(versionRevision865(admin.id,version,revision.soportes)).toMatch(/^[a-f0-9]{64}$/)
    // CI db push no concede los grants ordinarios de producción. Solo dentro
    // de esta transacción de QA, reproducirlos; no tocar los grants protegidos
    // ni dejar privilegios nuevos al concluir.
    const tablas=['User','Cliente','Pedido','Factura','Pago','Abono','CorreccionAbono','PedidoSaldoFavorMovimiento','EntregaEncargadoItem','Historial','EntregaExigible','CierreDia','PedidoItem','ReceivableEntry','Trabajador','Regularizacion','ResponsibilityCase']
    const antes=await db.fiadoConciliacion.count()
    await expect(db.$transaction(async tx=>{
      await tx.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO app_write')
      await tx.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE ON '+tablas.map(t=>'public."'+t+'"').join(',')+' TO app_write')
      await tx.$executeRawUnsafe('SET LOCAL ROLE app_write')
      const [rol]=await tx.$queryRaw<Array<{rol:string}>>`SELECT current_user AS rol`
      expect(rol.rol).toBe('app_write')
      const rolDb={$transaction: ((fn:(t:Prisma.TransactionClient)=>Promise<unknown>)=>fn(tx)) as unknown as PrismaClient['$transaction']}
      const resultado=await confirmarConciliacion865(rolDb,{solicitud:revision.solicitud,version,requestKey:key,actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:'revision865:'+key,soportes:revision.soportes})
      expect(resultado).toMatchObject({montoCentavos:2300000,deduped:false,ingresoNuevoCentavos:0})
      expect(await tx.fiadoConciliacionSoporte.count({where:{conciliacionId:resultado.conciliacionId}})).toBe(3)
      expect((await tx.factura.findUniqueOrThrow({where:{id:fb.id}})).saldo.toNumber()).toBe(0)
      await tx.$executeRawUnsafe('RESET ROLE')
      throw new Error('QA_ROL_ROLLBACK_VERIFICADO')
    },{timeout:30000})).rejects.toThrow('QA_ROL_ROLLBACK_VERIFICADO')
    expect(await db.fiadoConciliacion.count()).toBe(antes)
    const roles=await db.$queryRaw<Array<{rolname:string}>>`SELECT rolname FROM pg_roles WHERE rolname='app_read'`
    if(roles.length) {
      const [permiso]=await db.$queryRaw<Array<{lectura:boolean}>>`SELECT has_table_privilege('app_read','public."FiadoConciliacionSoporte"','SELECT') lectura`
      expect(permiso.lectura).toBe(false)
    }
  })
  it('un escritor sin lock asesor retiene la fila; al cambiarla la versión caduca sin reconocer dinero', async()=>{
    const {leerPreviewConciliacion865,solicitud,soportes,b,admin,pago}=await prepararPreview()
    const {confirmarConciliacion865}=await import('../../fiado-conciliacion-command-865')
    const previo=await leerPreviewConciliacion865(db,solicitud)
    if(previo.estado!=='PREVIEW')throw new Error(JSON.stringify(previo))
    const entrada={solicitud,soportes,version:previo.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()}
    let abrir!:()=>void, liberar!:()=>void
    const bloqueado=new Promise<void>(r=>{abrir=r}), continuar=new Promise<void>(r=>{liberar=r})
    const escritor=db.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "Pedido" WHERE id=${b.id} FOR UPDATE`
      abrir(); await continuar
      await tx.pedido.update({where:{id:b.id},data:{entregaNoAntesDe:'10:00'}})
    },{timeout:10000})
    await bloqueado
    const acto=confirmarConciliacion865(db,entrada).then(()=>null,e=>e)
    let esperaObservada=false
    try {
      for(let i=0;i<30;i++){
        const [fila]=await db.$queryRaw<Array<{bloqueado:boolean}>>`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE '%FROM "Pedido" WHERE id IN%FOR UPDATE%') AS bloqueado`
        if(fila.bloqueado){esperaObservada=true;break}
        await new Promise(r=>setTimeout(r,50))
      }
    } finally{ liberar() }
    await escritor
    expect(esperaObservada).toBe(true)
    expect(await acto).toMatchObject({message:'CONCILIACION_865_VERSION_OBSOLETA'})
    expect(await db.fiadoConciliacion.count({where:{pagoR2Id:pago.id}})).toBe(0)
    expect((await db.pedido.findUniqueOrThrow({where:{id:b.id}})).saldo.toNumber()).toBe(23000)
  })
  it('el comando de escritura rechaza soportes omitidos, manipulados o no vinculados a su clave',async()=>{
    const {leerPreviewConciliacion865,solicitud,soportes,admin,pago}=await prepararPreview()
    const {confirmarConciliacion865}=await import('../../fiado-conciliacion-command-865')
    const previo=await leerPreviewConciliacion865(db,solicitud)
    if(previo.estado!=='PREVIEW')throw new Error(JSON.stringify(previo))
    const entrada={solicitud,soportes,version:previo.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()}
    await expect(confirmarConciliacion865(db,{...entrada,soportes:undefined} as unknown as typeof entrada)).rejects.toThrow('CONCILIACION_865_SOPORTE_INVALIDO')
    await expect(confirmarConciliacion865(db,{...entrada,soportes:soportes.slice(0,2)})).rejects.toThrow('CONCILIACION_865_SOPORTE_INVALIDO')
    await expect(confirmarConciliacion865(db,{...entrada,solicitud:{...solicitud,reciboR1:{...solicitud.reciboR1,reciboId:randomUUID()}}})).rejects.toThrow('CONCILIACION_865_SOPORTE_INVALIDO')
    expect(await db.fiadoConciliacion.count({where:{pagoR2Id:pago.id}})).toBe(0)
  })
  it('rechaza rol no ADMIN y revierte la transacción íntegra si hay un fallo después de escribir', async () => {
    const { confirmarConciliacion865 } = await import('../../fiado-conciliacion-command-865')
    const { leerPreviewConciliacion865, solicitud, soportes, b, admin }=await prepararPreview()
    const preview=await leerPreviewConciliacion865(db,solicitud)
    if(preview.estado!=='PREVIEW')throw new Error(JSON.stringify(preview))
    const noAdmin=await db.user.create({data:{username:`qa-asist-${randomUUID()}`,password:'NO-LOGIN',rol:'ASISTENTE'}})
    const request={solicitud,soportes,version:preview.version,requestKey:randomUUID(),actorId:admin.id,autorizadoPorId:admin.id,autorizacionRef:randomUUID()}
    const conteo=()=>Promise.all([db.pago.count(),db.regularizacion.count(),db.responsibilityCase.count(),db.receivableEntry.count(),db.fiadoConciliacion.count(),db.fiadoConciliacionSoporte.count(),db.historial.count()])
    const antes=await conteo()
    await expect(confirmarConciliacion865(db,{...request,actorId:noAdmin.id})).rejects.toThrow('CONCILIACION_865_SIN_AUTORIZACION')
    const falla={ $transaction: ((fn:(tx:Prisma.TransactionClient)=>Promise<unknown>)=>db.$transaction(async tx=>{await fn(tx);throw new Error('FALLO_QA_DESPUES_DE_ESCRIBIR')})) as unknown as PrismaClient['$transaction'] }
    await expect(confirmarConciliacion865(falla,request)).rejects.toThrow('FALLO_QA_DESPUES_DE_ESCRIBIR')
    expect(await conteo()).toEqual(antes)
    expect(await db.pedido.findUniqueOrThrow({where:{id:b.id}})).toMatchObject({saldo:b.saldo,totalPagado:b.totalPagado})
    expect(await confirmarConciliacion865(db,request)).toMatchObject({deduped:false,ingresoNuevoCentavos:0})
  })

})
