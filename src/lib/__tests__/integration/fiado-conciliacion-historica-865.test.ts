import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { afterAll, describe, expect, it } from 'vitest'
import { leerEvidenciaFifo865 } from '../../fiado-conciliacion-historica-db'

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
