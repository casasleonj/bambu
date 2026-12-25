import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { afterAll, describe, expect, it } from 'vitest'
import { acreditarCajaPago865, acreditarVinculoPagoFifo865, leerEvidenciaFifo865 } from '../../fiado-conciliacion-historica-db'

const db = new PrismaClient()
afterAll(() => db.$disconnect())

describe('lectura histórica FIFO en PostgreSQL (#865)', () => {
  it('reconstruye evidencia del titular, no filtra saldos ajenos y no escribe', async () => {
    const cliente = await db.cliente.create({ data: { nombre: 'Cliente sintético #865', telefono: randomUUID(), direccion: 'QA', barrio: 'Centro' } })
    const otro = await db.cliente.create({ data: { nombre: 'Otro cliente sintético #865', telefono: randomUUID(), direccion: 'QA', barrio: 'Centro' } })
    async function pedido(clienteId: string) {
      return db.pedido.create({ data: { clienteId, total: 100, totalPagado: 0, saldo: 100 },
        select: { id: true, numero: true, saldo: true, updatedAt: true } })
    }
    const viejo = await pedido(cliente.id)
    const nuevo = await pedido(cliente.id)
    const ajeno = await pedido(otro.id)
    const desde = new Date('2026-12-14T12:00:00Z')
    const hasta = new Date('2026-12-15T12:00:00Z')
    const auditar = (p: typeof viejo, fecha: Date) => db.historial.create({ data: {
      entidad: 'Pedido', registroId: cliente.id, accion: 'UPDATE', fecha,
      datos: JSON.stringify({
        operacion: 'COBRO_FIADO_V2', huella: randomUUID(), origen: 'ENTREGA_OFICINA', pedidoEntregadoId: nuevo.id,
        resultado: { clienteId: cliente.id, montoRecibido: 40, montoAplicado: 40, montoSobrante: 0,
          pagosAplicados: [{ pedidoId: p.id, numero: p.numero, montoAplicado: 40 }] },
      }),
    }, select: { id: true } })
    const valido = await auditar(viejo, desde)
    const noAutorizado = await auditar(ajeno, new Date(desde.getTime() + 1))
    await auditar(viejo, hasta)
    const conteo = () => Promise.all([db.pago.count(), db.abono.count(), db.deudaTrabajador.count(), db.fiadoTraslado.count(), db.historial.count()])
    const antes = await conteo()
    const [primero, segundo] = await Promise.all([
      leerEvidenciaFifo865(db, cliente.id, { desde, hasta }),
      leerEvidenciaFifo865(db, cliente.id, { desde, hasta }),
    ])
    expect(primero).toEqual(segundo)
    expect(primero.items).toEqual([
      expect.objectContaining({ estado: 'TRAZA_REGISTRADA', auditoriaId: valido.id, pedidoOrigen: expect.objectContaining({ id: nuevo.id }),
        aplicaciones: [expect.objectContaining({ pedido: expect.objectContaining({ id: viejo.id }), montoCentavos: 4000, esOtroPedido: true })] }),
      { estado: 'POR_CONCILIAR', auditoriaId: noAutorizado.id, motivo: 'PEDIDO_NO_VERIFICABLE', registradoAt: new Date(desde.getTime() + 1).toISOString() },
    ])
    expect(await conteo()).toEqual(antes)
    expect(await db.pedido.findUnique({ where: { id: nuevo.id }, select: { id: true, numero: true, saldo: true, updatedAt: true } })).toEqual(nuevo)
    await expect(leerEvidenciaFifo865(db, cliente.id, { desde: hasta, hasta: desde })).rejects.toThrow('VENTANA_CONCILIACION_INVALIDA')
  })

  it('no presenta un período truncado como si la evidencia estuviera completa', async () => {
    const desde = new Date('2026-12-10T01:00:00Z')
    const hasta = new Date('2026-12-10T02:00:00Z')
    const titular = randomUUID()
    await db.historial.createMany({ data: Array.from({ length: 501 }, () => ({
      entidad: 'Pedido', registroId: titular, accion: 'UPDATE', fecha: desde, datos: 'COBRO_FIADO_V2',
    })) })
    expect(await leerEvidenciaFifo865(db, titular, { desde, hasta })).toEqual({ estado: 'ACOTAR_PERIODO', items: [] })
  })
})

describe('identidades históricas unificadas (#865)', () => {
  async function prepararTitular() {
    const clave = randomUUID()
    const cliente = await db.cliente.create({ data: { nombre: 'Titular sintético', telefono: clave, direccion: 'QA', barrio: 'Centro' } })
    const autor = await db.user.create({ data: { username: `qa865-${clave}`, password: 'NO-LOGIN', rol: 'ADMIN' } })
    const origenes = [randomUUID(), randomUUID()]
    await db.clienteUnificacion.createMany({ data: origenes.map(origenId => ({
      origenId, destinoId: cliente.id, operacionId: clave, perfilOrigen: {}, relaciones: {}, motivo: 'Fixture sintética', autorId: autor.id,
    })) })
    return { cliente, origenes }
  }

  it('recupera N:1 sin mezclar identidades de traza ni pedidos de terceros', async () => {
    const { cliente, origenes } = await prepararTitular()
    const tercero = await db.cliente.create({ data: { nombre: 'Ajeno sintético', telefono: randomUUID() } })
    const pedido = (clienteId: string) => db.pedido.create({ data: { clienteId, total: 100, saldo: 100 }, select: { id: true, numero: true } })
    const anterior = await pedido(cliente.id)
    const entrega = await pedido(cliente.id)
    const ajeno = await pedido(tercero.id)
    const desde = new Date('2026-12-16T12:00:00Z')
    const hasta = new Date('2026-12-17T12:00:00Z')
    const crear = (registroId: string, clienteId: string, destino: typeof anterior, ms: number) =>
      db.historial.create({ data: {
        entidad: 'Pedido', accion: 'UPDATE', registroId, fecha: new Date(desde.getTime() + ms),
        datos: JSON.stringify({
          operacion: 'COBRO_FIADO_V2', huella: randomUUID(), origen: 'ENTREGA_OFICINA', pedidoEntregadoId: entrega.id,
          resultado: { clienteId, montoRecibido: 40, montoAplicado: 40, montoSobrante: 0,
            pagosAplicados: [{ pedidoId: destino.id, numero: destino.numero, montoAplicado: 40 }] },
        }),
      }, select: { id: true } })
    const primera = await crear(origenes[0], origenes[0], anterior, 1)
    const segunda = await crear(cliente.id, cliente.id, anterior, 2)
    const tercera = await crear(origenes[1], origenes[1], anterior, 3)
    const identidadFalsa = await crear(origenes[0], origenes[1], anterior, 4)
    const destinoAjeno = await crear(origenes[1], origenes[1], ajeno, 5)
    await crear(tercero.id, tercero.id, anterior, 6)
    const antes = await db.historial.count()
    const lectura = await leerEvidenciaFifo865(db, cliente.id, { desde, hasta })
    expect(lectura.items.map(i => [i.auditoriaId, i.estado])).toEqual([
      [primera.id, 'TRAZA_REGISTRADA'], [segunda.id, 'TRAZA_REGISTRADA'], [tercera.id, 'TRAZA_REGISTRADA'],
      [identidadFalsa.id, 'POR_CONCILIAR'], [destinoAjeno.id, 'POR_CONCILIAR'],
    ])
    expect(lectura.items[3]).toMatchObject({ motivo: 'REGISTRO_INCONSISTENTE' })
    expect(lectura.items[4]).toMatchObject({ motivo: 'PEDIDO_NO_VERIFICABLE' })
    expect(await leerEvidenciaFifo865(db, origenes[0], { desde, hasta })).toEqual(lectura)
    expect(await db.historial.count()).toBe(antes)
  })

  it('aplica el límite agregado a todas las identidades, no 500 por cada origen', async () => {
    const { cliente, origenes } = await prepararTitular()
    const desde = new Date('2026-12-17T12:00:00Z')
    const hasta = new Date('2026-12-17T13:00:00Z')
    await db.historial.createMany({ data: Array.from({ length: 501 }, (_, i) => ({
      entidad: 'Pedido', accion: 'UPDATE', registroId: i < 250 ? origenes[0] : origenes[1],
      fecha: desde, datos: 'COBRO_FIADO_V2',
    })) })
    expect(await leerEvidenciaFifo865(db, cliente.id, { desde, hasta })).toEqual({ estado: 'ACOTAR_PERIODO', items: [] })
  })
})

describe('nexo Pago-auditoría FIFO persistido (#865)', () => {
  async function fixture(opcion: 'valido' | 'sinReferencia' | 'colision' | 'dosPagos' | 'montoDistinto' | 'sinReceptor') {
    const cliente = await db.cliente.create({ data: { nombre: 'QA vínculo #865', telefono: randomUUID() } })
    const otro = await db.cliente.create({ data: { nombre: 'QA otro', telefono: randomUUID() } })
    const rep = await db.trabajador.create({ data: { nombre: 'QA receptor', rol: 'REPARTIDOR' } })
    const pedido = (clienteId: string) => db.pedido.create({ data: { clienteId, total: 100, saldo: 100 }, select: { id: true, numero: true } })
    const a = await pedido(cliente.id), b = await pedido(cliente.id), ajeno = await pedido(otro.id)
    const ref = randomUUID()
    const receptor = opcion === 'sinReceptor' ? null : rep.id
    const p = await db.pago.create({ data: { pedidoId: a.id, monto: opcion === 'dosPagos' ? 20 : 40, metodo: 'EFECTIVO', offlineId: ref, recibidoPorId: receptor } })
    if (opcion === 'dosPagos') await db.pago.create({ data: { pedidoId: a.id, monto: 20, metodo: 'NEQUI', offlineId: ref, recibidoPorId: receptor } })
    await db.pago.create({ data: { pedidoId: b.id, monto: 10, metodo: 'EFECTIVO', offlineId: ref, recibidoPorId: receptor } })
    if (opcion === 'colision') await db.pago.create({ data: { pedidoId: ajeno.id, monto: 10, metodo: 'EFECTIVO', offlineId: ref, recibidoPorId: receptor } })
    const montoA = opcion === 'montoDistinto' ? 41 : 40
    const auditoria = await db.historial.create({ data: {
      id: `cobro-fiado:entrega:${ref}`, entidad: 'Pedido', registroId: cliente.id, accion: 'UPDATE',
      datos: JSON.stringify({ operacion: 'COBRO_FIADO_V2', huella: randomUUID(), origen: 'ENTREGA_RUTA',
        pedidoEntregadoId: b.id, recibidoPorId: receptor, resultado: {
          referencia: opcion === 'sinReferencia' ? null : ref, clienteId: cliente.id,
          montoRecibido: montoA + 10, montoAplicado: montoA + 10, montoSobrante: 0,
          pagosAplicados: [{ pedidoId: a.id, numero: a.numero, montoAplicado: montoA }, { pedidoId: b.id, numero: b.numero, montoAplicado: 10 }],
      } }),
    } })
    return { cliente, otro, p, auditoria }
  }
  const leer = (clienteId: string, pagoId: string) => db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    return acreditarVinculoPagoFifo865(tx, clienteId, pagoId)
  }, { isolationLevel: 'RepeatableRead' })
  it('acredita un Pago único de un batch real y no lo expone a otro titular', async () => {
    const { cliente, otro, p, auditoria } = await fixture('valido')
    const conteo = () => Promise.all([db.pago.count(), db.historial.count(), db.pedido.count()])
    const antes = await conteo()
    expect(await leer(cliente.id, p.id)).toEqual({
      estado: 'ACREDITADO', auditoriaId: auditoria.id, pagoId: p.id,
      evidenciaRef: `Historial:${auditoria.id}/Pago:${p.id}`,
    })
    expect(await leer(otro.id, p.id)).toEqual({ estado: 'NO_ACREDITADO' })
    expect(await conteo()).toEqual(antes)
  })
  it('recupera el vínculo que realmente persiste el escritor FIFO de entrega', async () => {
    const { aplicarCobroEntregaFifo, listarPedidosCobro } = await import('../../cobro-entrega-fifo')
    const { acquireAdvisoryLockTx } = await import('../../locks')
    const { registrarEntregaExigible } = await import('../../entregas-exigibles-db')
    const cliente = await db.cliente.create({ data: { nombre: 'QA escritor FIFO', telefono: randomUUID() } })
    const rep = await db.trabajador.create({ data: { nombre: 'QA receptor FIFO', rol: 'REPARTIDOR' } })
    const fecha = new Date('2026-12-10T15:00:00Z')
    const a = await db.pedido.create({ data: {
      clienteId: cliente.id, total: 100, saldo: 100, fecha, entregadoAt: fecha, estadoEntrega: 'ENTREGADO',
      items: { create: { producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 1, precio: 100, subtotal: 100 } },
    } })
    const b = await db.pedido.create({ data: {
      clienteId: cliente.id, total: 100, saldo: 100, fecha: new Date('2026-12-11T15:00:00Z'), estadoEntrega: 'EN_RUTA',
    } })
    await db.$transaction(tx => registrarEntregaExigible(tx, {
      pedidoId: a.id, entregadoAt: fecha, lineas: [{ producto: 'PACA_AGUA', cantidad: 1, precioCents: 10000 }],
      pedido: { total: 100, totalPagado: 0, saldo: 100 },
    }))
    const offlineId = randomUUID()
    const resultado = await db.$transaction(async tx => {
      await acquireAdvisoryLockTx(tx, 'CARTERA', cliente.id)
      const pedidosBloqueados = new Set([b.id, ...await listarPedidosCobro(tx, [cliente.id])])
      for (const id of [...pedidosBloqueados].sort()) await acquireAdvisoryLockTx(tx, 'PEDIDO', id)
      return aplicarCobroEntregaFifo(tx, {
        pedidosBloqueados,
        clienteId: cliente.id, pedidoId: b.id, pedidoNumero: b.numero, saldoPedidoCentavos: 10000,
        pagos: [{ metodo: 'EFECTIVO', monto: 40 }], offlineId,
        extrasPago: { recibidoPorId: rep.id, ocurridoAt: null }, origen: 'ENTREGA_RUTA',
      })
    })
    expect(resultado?.pagosOtros).toEqual([expect.objectContaining({ pedidoId: a.id, montoAplicado: 40 })])
    const pago = await db.pago.findFirstOrThrow({ where: { pedidoId: a.id, offlineId } })
    const [antes, lectura] = [await db.historial.count(), await leer(cliente.id, pago.id)]
    expect(lectura).toMatchObject({ estado: 'ACREDITADO', auditoriaId: `cobro-fiado:entrega:${offlineId}`, pagoId: pago.id })
    expect(await db.historial.count()).toBe(antes)
  })
  it.each(['sinReferencia', 'colision', 'dosPagos', 'montoDistinto', 'sinReceptor'] as const)('no acredita el patrón %s', async opcion => {
    const { cliente, p } = await fixture(opcion)
    expect(await leer(cliente.id, p.id)).toEqual({ estado: 'NO_ACREDITADO' })
  })
})

describe('recepción de caja acreditada #865 (sin inferir por saldo)', () => {
  async function preparar() {
    const id = randomUUID()
    const c = await db.cliente.create({ data: { nombre: 'QA caja #865', telefono: id } })
    const admin = await db.user.create({ data: { username: `qa865-caja-${id}`, password: 'NO-LOGIN', rol: 'ADMIN' } })
    const p = await db.pedido.create({ data: { clienteId: c.id, total: 100, saldo: 100 } })
    return { c, admin, p }
  }
  const leer = (clienteId: string, pagoId: string, cents: number) => db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    return acreditarCajaPago865(tx, clienteId, pagoId, cents)
  }, { isolationLevel: 'RepeatableRead' })
  it('no confunde EFECTIVO capturado con efectivo entregado; acredita una entrega anclada exacta', async () => {
    const { c, admin, p } = await preparar()
    const pago = await db.pago.create({ data: { pedidoId: p.id, monto: 40, metodo: 'EFECTIVO', confirmacion: 'CONFIRMADO' } })
    expect(await leer(c.id, pago.id, 4000)).toEqual({ confirmacionCaja: 'PENDIENTE', evidenciaCajaRef: null })
    const entrega = await db.entregaEncargado.create({ data: {
      fecha: new Date('2026-12-14T00:00:00Z'), encargadoId: admin.id, registradaPorId: admin.id, total: 40,
      items: { create: { pagoId: pago.id, monto: 40 } },
    }, include: { items: true } })
    expect(await leer(c.id, pago.id, 4000)).toEqual({ confirmacionCaja: 'CONFIRMADA', evidenciaCajaRef: `EntregaEncargadoItem:${entrega.items[0].id}` })
    expect(await leer(c.id, pago.id, 4001)).toEqual({ confirmacionCaja: 'PENDIENTE', evidenciaCajaRef: null })
    await db.pago.update({ where: { id: pago.id }, data: { confirmacion: 'DISCREPANTE' } })
    expect(await leer(c.id, pago.id, 4000)).toMatchObject({ confirmacionCaja: 'PENDIENTE' })
  })
  it('reconoce un comprobante del abono espejo sin contar un segundo cobro', async () => {
    const { c, admin, p } = await preparar()
    const pago = await db.pago.create({ data: { pedidoId: p.id, monto: 40, metodo: 'EFECTIVO', confirmacion: 'CONFIRMADO' } })
    const factura = await db.factura.create({ data: { numero: `QA-${randomUUID()}`, clienteId: c.id, pedidoId: p.id, subtotal: 100, total: 100, saldo: 60, montoPagado: 40 } })
    const abono = await db.abono.create({ data: { numero: `QA-${randomUUID()}`, facturaId: factura.id, clienteId: c.id, pedidoId: p.id, monto: 40, metodoPago: 'EFECTIVO', origenCobro: 'ESPEJO_PAGO', pagoOrigenId: pago.id } })
    const entrega = await db.entregaEncargado.create({ data: { fecha: new Date('2026-12-14T00:00:00Z'), encargadoId: admin.id, registradaPorId: admin.id, total: 40, items: { create: { abonoId: abono.id, monto: 40 } } }, include: { items: true } })
    expect(await leer(c.id, pago.id, 4000)).toEqual({ confirmacionCaja: 'CONFIRMADA', evidenciaCajaRef: `EntregaEncargadoItem:${entrega.items[0].id}` })
  })
  it('solo acredita digital con confirmación explícita, no un reportado o confirmado sin actor/fecha', async () => {
    const { c, admin, p } = await preparar()
    const pago = await db.pago.create({ data: { pedidoId: p.id, monto: 40, metodo: 'NEQUI', confirmacion: 'REPORTADO' } })
    expect(await leer(c.id, pago.id, 4000)).toMatchObject({ confirmacionCaja: 'PENDIENTE' })
    await db.pago.update({ where: { id: pago.id }, data: { confirmacion: 'CONFIRMADO' } })
    expect(await leer(c.id, pago.id, 4000)).toMatchObject({ confirmacionCaja: 'PENDIENTE' })
    const confirmadoAt = new Date('2026-12-14T15:00:00Z')
    await db.pago.update({ where: { id: pago.id }, data: { confirmadoPorId: admin.id, confirmadoAt } })
    expect(await leer(c.id, pago.id, 4000)).toEqual({ confirmacionCaja: 'CONFIRMADA', evidenciaCajaRef: `PagoConfirmacion:${pago.id}:${confirmadoAt.toISOString()}` })
    expect(await leer('otro-titular', pago.id, 4000)).toMatchObject({ confirmacionCaja: 'PENDIENTE' })
  })
})
