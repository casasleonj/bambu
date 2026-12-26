// @tests ADR-MONETARIO-002 §1 (épica #447, Fase D) — corrección de precio con recálculo.
//
// Contra Postgres real y los casos de uso reales:
//   1. Aplicada por ADMIN: ítem, columna legacy, total, saldo, estadoPago y factura se
//      recalculan juntos y respetan las reglas de integridad (V1: pagado + saldo = total;
//      V3: factura con el mismo saldo).
//   2. #616: solo el ADMIN corrige (el ASISTENTE ya no solicita); las solicitudes PENDIENTE anteriores las resuelve un ADMIN.
//   3. Pagó de más → se rechaza y no cambia nada.
//   4. Precio raro se marca; idempotencia; una pendiente por línea; obsoleta; cancelado.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, getSeededCliente, uniqueId, sembrarSolicitudPendiente, numeroUnico } from './setup'
import {
  SolicitarCorreccionPrecioUseCase,
  ResolverCorreccionPrecioUseCase,
} from '@/modules/pedidos/application/use-cases/CorreccionPrecioUseCases'

let adminId: string
let clienteId: string

/** Pedido de 10 PACA_AGUA a $2.500 = $25.000, con factura, opcionalmente con un pago previo. */
async function crearPedido(pagado = 0, extra: Record<string, unknown> = {}) {
  const total = 25000
  const pedido = await testPrisma.pedido.create({
    data: {
      clienteId,
      canal: 'DOMICILIO',
      origen: 'PEDIDO',
      estadoEntrega: 'ENTREGADO',
      estado: 'ENTREGADO',
      estadoPago: pagado === 0 ? 'PENDIENTE' : pagado >= total ? 'PAGADO' : 'PARCIAL',
      total,
      totalPagado: pagado,
      saldo: total - pagado,
      cPacaAguaPed: 10,
      cPacaAguaEnt: 10,
      precioPacaAgua: 2500,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 10, precio: 2500, subtotal: total }] },
      ...extra,
    },
  })
  await testPrisma.factura.create({
    data: {
      numero: numeroUnico('FAC'),
      clienteId,
      pedidoId: pedido.id,
      subtotal: total,
      total,
      saldo: total - pagado,
      montoPagado: pagado,
      estado: pagado === 0 ? 'EMITIDA' : pagado >= total ? 'PAGADA' : 'PARCIAL',
    },
  })
  if (pagado > 0) {
    await testPrisma.pago.create({ data: { pedidoId: pedido.id, metodo: 'EFECTIVO', monto: pagado, confirmacion: 'CONFIRMADO' } })
  }
  return pedido
}

async function estado(pedidoId: string) {
  const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedidoId }, include: { items: true, factura: true } })
  return {
    total: Number(p.total),
    saldo: Number(p.saldo),
    totalPagado: Number(p.totalPagado),
    estadoPago: p.estadoPago,
    precioLegacy: Number(p.precioPacaAgua),
    itemPrecio: Number(p.items[0].precio),
    itemSubtotal: Number(p.items[0].subtotal),
    facTotal: Number(p.factura?.total),
    facSaldo: Number(p.factura?.saldo),
    facEstado: p.factura?.estado,
  }
}

const solicitar = new SolicitarCorreccionPrecioUseCase()
const resolver = new ResolverCorreccionPrecioUseCase()

async function mensajeDe(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'NO_LANZO'
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

describe('Corrección de precio (ADR-MONETARIO-002 §1)', () => {
  let asistenteId: string

  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await getSeededCliente()).id
    const asistente = await testPrisma.user.findUnique({ where: { username: 'asistente' } })
    asistenteId = asistente?.id ?? adminId
  })
  afterAll(async () => {
    await disconnect()
  })

  it('ADMIN aplica en el acto: ítem, legacy, total, saldo, estadoPago y factura se recalculan juntos', async () => {
    const p = await crearPedido()
    const r = await solicitar.execute({
      pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'se prometió $2.300', actorId: adminId, actorRol: 'ADMIN',
    })
    expect(r.estado).toBe('APLICADA')
    expect(r.totalAntes).toBe(25000)
    expect(r.totalDespues).toBe(23000)
    const e = await estado(p.id)
    expect(e).toMatchObject({
      total: 23000, saldo: 23000, totalPagado: 0, estadoPago: 'PENDIENTE',
      precioLegacy: 2300, itemPrecio: 2300, itemSubtotal: 23000,
      facTotal: 23000, facSaldo: 23000, facEstado: 'EMITIDA',
    })
    // Integridad V1 / V3
    expect(e.totalPagado + e.saldo).toBe(e.total)
    expect(e.facSaldo).toBe(e.saldo)
    const fila = await testPrisma.pedidoCorreccionPrecio.findUniqueOrThrow({ where: { id: r.id } })
    expect(fila).toMatchObject({ estado: 'APLICADA', resueltoPorId: adminId, motivo: 'se prometió $2.300' })
    expect(Number(fila.delta)).toBe(-2000)
    const item = await testPrisma.pedidoItem.findFirstOrThrow({ where: { pedidoId: p.id } })
    expect(item).toMatchObject({ precioOrigen: 'manual', autorizadoPorAdmin: true, autorizadoPorId: adminId })
  })

  it('subir el precio también recalcula (total, saldo y factura suben)', async () => {
    const p = await crearPedido()
    await solicitar.execute({ pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2600, motivo: 'precio vigente', actorId: adminId, actorRol: 'ADMIN' })
    const e = await estado(p.id)
    expect(e).toMatchObject({ total: 26000, saldo: 26000, facTotal: 26000, facSaldo: 26000 })
  })

  it('con abono parcial: el saldo descuenta lo pagado y la factura queda PARCIAL con el mismo saldo', async () => {
    const p = await crearPedido(10000)
    await solicitar.execute({ pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'ajuste', actorId: adminId, actorRol: 'ADMIN' })
    const e = await estado(p.id)
    expect(e).toMatchObject({ total: 23000, totalPagado: 10000, saldo: 13000, estadoPago: 'PARCIAL', facSaldo: 13000, facEstado: 'PARCIAL' })
  })

  it('pagado exacto al nuevo total: queda PAGADO y la factura PAGADA', async () => {
    const p = await crearPedido(23000)
    await solicitar.execute({ pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'ajuste', actorId: adminId, actorRol: 'ADMIN' })
    const e = await estado(p.id)
    expect(e).toMatchObject({ total: 23000, saldo: 0, estadoPago: 'PAGADO', facEstado: 'PAGADA', facSaldo: 0 })
  })

  it('pagó de más: el excedente pasa a saldo a favor, el pedido queda pagado por su nuevo total y los Pago no se tocan (#533)', async () => {
    const p = await crearPedido(25000)
    const antes = Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: clienteId } })).saldoFavor)
    const r = await solicitar.execute({ pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'ajuste', actorId: adminId, actorRol: 'ADMIN' })
    expect(r).toMatchObject({ estado: 'APLICADA', totalAntes: 25000, totalDespues: 23000, excedenteAcreditado: 2000 })
    const e = await estado(p.id)
    expect(e).toMatchObject({ total: 23000, saldo: 0, totalPagado: 23000, estadoPago: 'PAGADO', facTotal: 23000, facSaldo: 0, facEstado: 'PAGADA' })
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: clienteId } })).saldoFavor)).toBe(antes + 2000)
    const pagos = await testPrisma.pago.findMany({ where: { pedidoId: p.id } })
    expect(pagos.map((g) => Number(g.monto))).toEqual([25000])
  })

  it('#616: el ASISTENTE ya no puede corregir el precio: FORBIDDEN, no se crea nada y el pedido no cambia', async () => {
    const p = await crearPedido()
    const msg = await mensajeDe(solicitar.execute({
      pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'cliente reclama', actorId: asistenteId, actorRol: 'ASISTENTE',
    }))
    expect(msg).toMatch(/^FORBIDDEN/)
    expect(await testPrisma.pedidoCorreccionPrecio.count({ where: { pedidoId: p.id } })).toBe(0)
    expect(await estado(p.id)).toMatchObject({ total: 25000, itemPrecio: 2500, facTotal: 25000 })
  })

  it('#616: el ADMIN deja el rastro completo: producto, precio anterior y nuevo, quién, cuándo, motivo y efecto en el total', async () => {
    const p = await crearPedido()
    await solicitar.execute({ pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'precio acordado por volumen', actorId: adminId, actorRol: 'ADMIN' })
    const fila = await testPrisma.pedidoCorreccionPrecio.findFirstOrThrow({ where: { pedidoId: p.id } })
    expect(fila).toMatchObject({
      producto: 'PACA_AGUA', estado: 'APLICADA', motivo: 'precio acordado por volumen', solicitadoPorId: adminId, resueltoPorId: adminId,
    })
    expect(Number(fila.precioAnterior)).toBe(2500)
    expect(Number(fila.precioNuevo)).toBe(2300)
    expect(Number(fila.totalAntes)).toBe(25000)
    expect(Number(fila.totalDespues)).toBe(23000)
    expect(fila.solicitadoAt).toBeInstanceOf(Date)
  })

  it('el ASISTENTE no puede resolver; el ADMIN autoriza y se aplica', async () => {
    const p = await crearPedido()
    const s = await sembrarSolicitudPendiente(p.id, { precioNuevo: 2300, motivo: 'cliente reclama', solicitadoPorId: asistenteId })
    const prohibido = await mensajeDe(resolver.execute({ correccionId: s.id, resolucion: 'AUTORIZAR', actorId: asistenteId, actorRol: 'ASISTENTE' }))
    expect(prohibido).toMatch(/^FORBIDDEN/)
    expect(await estado(p.id)).toMatchObject({ total: 25000 })

    const r = await resolver.execute({ correccionId: s.id, resolucion: 'AUTORIZAR', actorId: adminId, actorRol: 'ADMIN', nota: 'ok' })
    expect(r).toMatchObject({ estado: 'APLICADA', totalAntes: 25000, totalDespues: 23000, deduped: false })
    expect(await estado(p.id)).toMatchObject({ total: 23000, saldo: 23000, facTotal: 23000 })
    const fila = await testPrisma.pedidoCorreccionPrecio.findUniqueOrThrow({ where: { id: s.id } })
    expect(fila).toMatchObject({ solicitadoPorId: asistenteId, resueltoPorId: adminId, notaResolucion: 'ok' })

    // Resolver otra vez: deduped, sin segundo recálculo.
    const otra = await resolver.execute({ correccionId: s.id, resolucion: 'AUTORIZAR', actorId: adminId, actorRol: 'ADMIN' })
    expect(otra.deduped).toBe(true)
    expect(await estado(p.id)).toMatchObject({ total: 23000 })
  })

  it('el ADMIN rechaza: nada cambia y la solicitud queda RECHAZADA', async () => {
    const p = await crearPedido()
    const s = await sembrarSolicitudPendiente(p.id, { precioNuevo: 2300, motivo: 'cliente reclama', solicitadoPorId: asistenteId })
    const r = await resolver.execute({ correccionId: s.id, resolucion: 'RECHAZAR', actorId: adminId, actorRol: 'ADMIN', nota: 'no procede' })
    expect(r.estado).toBe('RECHAZADA')
    expect(await estado(p.id)).toMatchObject({ total: 25000, itemPrecio: 2500 })
  })

  it('precio raro (< $2.000 en paca) se marca; ADMIN lo aplica', async () => {
    const p = await crearPedido()
    const r = await solicitar.execute({ pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 1500, motivo: 'regalo autorizado', actorId: adminId, actorRol: 'ADMIN' })
    expect(r.precioRaro).toBe(true)
    expect(r.estado).toBe('APLICADA')
    expect(await estado(p.id)).toMatchObject({ total: 15000 })
  })


  it('idempotente por offlineId; una sola pendiente por línea', async () => {
    const p = await crearPedido()
    const offlineId = uniqueId('cp')
    const a = await solicitar.execute({ pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'x y z', actorId: adminId, actorRol: 'ADMIN', offlineId })
    const b = await solicitar.execute({ pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'x y z', actorId: adminId, actorRol: 'ADMIN', offlineId })
    expect(b).toMatchObject({ id: a.id, deduped: true })
    expect(await estado(p.id)).toMatchObject({ total: 23000 }) // el reintento no aplica dos veces

    // Una solicitud PENDIENTE histórica de la línea sigue bloqueando otra corrección hasta que un ADMIN la resuelva.
    const q = await crearPedido()
    await sembrarSolicitudPendiente(q.id, { precioNuevo: 2300, motivo: 'reclamo', solicitadoPorId: asistenteId })
    const otra = await mensajeDe(
      solicitar.execute({ pedidoId: q.id, producto: 'PACA_AGUA', precioNuevo: 2200, motivo: 'otra', actorId: adminId, actorRol: 'ADMIN' }),
    )
    expect(otra).toMatch(/^CORRECCION_PENDIENTE/)
  })

  it('#1332 inline: el mismo comando reintenta tras aplicar, pero no devuelve éxito de otro actor/pedido/precio/motivo', async () => {
    const trabajador = await testPrisma.trabajador.findFirstOrThrow({ where: { rol: 'REPARTIDOR' } })
    const viaje = await testPrisma.embarque.create({ data: { trabajadorId: trabajador.id, estado: 'EN_RUTA' } })
    const p = await crearPedido(10000, { embarqueId: viaje.id })
    const q = await crearPedido()
    const cmd = { pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'acuerdo cliente', actorId: adminId, actorRol: 'ADMIN', offlineId: uniqueId('cp'), esperado: { embarqueId: viaje.id, precio: 2500, cantidad: 10, total: 25000, totalPagado: 10000 } }
    const aplicado = await solicitar.execute(cmd)
    expect(await solicitar.execute(cmd)).toMatchObject({ id: aplicado.id, deduped: true })
    for (const otro of [{ ...cmd, pedidoId: q.id }, { ...cmd, actorId: asistenteId }, { ...cmd, precioNuevo: 2200 }, { ...cmd, motivo: 'otro motivo' }]) {
      expect(await mensajeDe(solicitar.execute(otro))).toMatch(/^CORRECCION_REFERENCIA_DISTINTA/)
    }
    expect(await testPrisma.pedidoCorreccionPrecio.count({ where: { offlineId: cmd.offlineId } })).toBe(1)
    expect(await estado(p.id)).toMatchObject({ total: 23000, totalPagado: 10000, saldo: 13000 })
    expect(await estado(q.id)).toMatchObject({ total: 25000 })
  })

  it.each(['precio', 'pago', 'cantidad', 'misión cerrada', 'misión ajena'])('#1332 inline rechaza evidencia obsoleta: %s, sin mutar', async (cambio) => {
    const trabajador = await testPrisma.trabajador.findFirstOrThrow({ where: { rol: 'REPARTIDOR' } })
    const viaje = await testPrisma.embarque.create({ data: { trabajadorId: trabajador.id, estado: cambio === 'misión cerrada' ? 'CERRADO' : 'EN_RUTA' } })
    const p = await crearPedido(10000, { embarqueId: viaje.id })
    const cmd = { pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'acuerdo cliente', actorId: adminId, actorRol: 'ADMIN', offlineId: uniqueId('cp'), esperado: { embarqueId: cambio === 'misión ajena' ? 'otro' : viaje.id, precio: cambio === 'precio' ? 2400 : 2500, cantidad: cambio === 'cantidad' ? 9 : 10, total: 25000, totalPagado: cambio === 'pago' ? 9000 : 10000 } }
    expect(await mensajeDe(solicitar.execute(cmd))).toMatch(/^CORRECCION_OBSOLETA/)
    expect(await estado(p.id)).toMatchObject({ total: 25000, totalPagado: 10000, saldo: 15000 })
    expect(await testPrisma.pedidoCorreccionPrecio.count({ where: { pedidoId: p.id } })).toBe(0)
  })

  it('solicitud obsoleta: si el precio de la línea cambió antes de autorizar, no se aplica', async () => {
    const p = await crearPedido()
    const s = await sembrarSolicitudPendiente(p.id, { precioNuevo: 2300, motivo: 'reclamo', solicitadoPorId: asistenteId })
    await testPrisma.pedidoItem.updateMany({ where: { pedidoId: p.id }, data: { precio: 2400, subtotal: 24000 } })
    const msg = await mensajeDe(resolver.execute({ correccionId: s.id, resolucion: 'AUTORIZAR', actorId: adminId, actorRol: 'ADMIN' }))
    expect(msg).toMatch(/^CORRECCION_OBSOLETA/)
    const fila = await testPrisma.pedidoCorreccionPrecio.findUniqueOrThrow({ where: { id: s.id } })
    expect(fila.estado).toBe('PENDIENTE')
  })

  it('validaciones: motivo, rol, precio, línea y pedido cancelado', async () => {
    const p = await crearPedido()
    const base = { pedidoId: p.id, producto: 'PACA_AGUA', precioNuevo: 2300, motivo: 'bien', actorId: adminId, actorRol: 'ADMIN' }
    expect(await mensajeDe(solicitar.execute({ ...base, motivo: ' ' }))).toMatch(/^MOTIVO_REQUERIDO/)
    expect(await mensajeDe(solicitar.execute({ ...base, actorRol: 'REPARTIDOR' }))).toMatch(/^FORBIDDEN/)
    expect(await mensajeDe(solicitar.execute({ ...base, precioNuevo: 0 }))).toMatch(/^PRECIO_INVALIDO/)
    expect(await mensajeDe(solicitar.execute({ ...base, precioNuevo: 2500 }))).toMatch(/^PRECIO_SIN_CAMBIO/)
    expect(await mensajeDe(solicitar.execute({ ...base, producto: 'BOTELLON' }))).toMatch(/^LINEA_NO_ENCONTRADA/)
    expect(await mensajeDe(solicitar.execute({ ...base, pedidoId: 'no-existe' }))).toMatch(/^PEDIDO_NOT_FOUND/)
    const c = await crearPedido(0, { estadoEntrega: 'CANCELADO', estado: 'CANCELADO', estadoPago: 'ANULADO', total: 0, saldo: 0 })
    expect(await mensajeDe(solicitar.execute({ ...base, pedidoId: c.id }))).toMatch(/^PEDIDO_NO_CORREGIBLE/)
    expect(await estado(p.id)).toMatchObject({ total: 25000 })
  })
})
