// @tests #746 / #630 F1-c (resto) — el día de Bogotá es [00:00, 00:00 del día siguiente). PostgreSQL guarda
// microsegundos: una fila de las 23:59:59.999500 es de ese día, y un filtro `lte 23:59:59.999` (o `lt` con ese
// fin) la deja fuera. Aquí: comisión de reparto, nómina, fiado al corte, numeración diaria de embarques,
// pedidos (API, consulta «para hoy»), stock, Reportes, planificador y filtro de Producción.
// Handlers, páginas y PostgreSQL reales; datos sintéticos en un día que ningún otro test usa.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/auth-guard', () => ({ requirePagePermission: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))
// La página de Reportes solo pinta cifras; el filtro de fechas es un componente de cliente.
vi.mock('@/app/(app)/reportes/reportes-filter', () => ({ ReportesFilter: () => null }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser, createTestCliente } from './setup'
import { comisionRepartidoresDelDia } from '@/lib/comision-repartidor'
import { POST as crearNomina } from '@/app/api/nomina/route'
import { GET as listarPedidos } from '@/app/api/pedidos/route'
import { resumirFiadoDeDiaPasado } from '@/lib/fiado-al-corte-dia'
import { getNextNumeroDia } from '@/lib/sequence'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaPedidoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPedidoRepository'
import { PrismaPlanificadorRepository } from '@/modules/planificador/infrastructure/PrismaPlanificadorRepository'
import { whereConsultaPedidos } from '@/lib/pedidos-consulta.repository'
import { leerFiltrosConsulta } from '@/lib/pedidos-consulta'
import { getStockDisponible } from '@/lib/stock'
import { construirFiltroProduccion } from '@/lib/produccion-filtros'
import ReportesPage from '@/app/(app)/reportes/page'
import { todayInBogota } from '@/lib/date-helpers'

const D = '2026-09-23'
const D1 = '2026-09-24'
const ULTIMO = `${D} 23:59:59.999500-05`
const MEDIANOCHE = `${D1} 00:00:00-05`
const TARIFA_AGUA = 400

async function fijar(tabla: string, columna: string, id: string, instanteSql: string) {
  await testPrisma.$executeRawUnsafe(`UPDATE "${tabla}" SET "${columna}" = $1::timestamptz WHERE id = $2`, instanteSql, id)
}
const unico = () => `b746-${randomUUID()}`

let adminId: string
let clienteId: string

async function repartidor(nombre: string) {
  return (await testPrisma.trabajador.create({ data: {
    nombre, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION', activo: true, comRepartAgua: TARIFA_AGUA,
  } })).id
}

async function pedido(o: { estadoEntrega?: 'PENDIENTE' | 'ENTREGADO'; total?: number; saldo?: number } = {}) {
  const total = o.total ?? 5000
  return testPrisma.pedido.create({ data: {
    clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total, totalPagado: total - (o.saldo ?? 0), saldo: o.saldo ?? 0,
    estadoEntrega: o.estadoEntrega ?? 'PENDIENTE', estado: o.estadoEntrega ?? 'PENDIENTE',
    // Mismo estado que exige chk_pedido_estadopago_proyectado.
    estadoPago: (o.saldo ?? 0) > 0 ? ((o.saldo ?? 0) < total ? 'PARCIAL' : 'PENDIENTE')
      : (o.estadoEntrega ?? 'PENDIENTE') === 'PENDIENTE' ? 'ANTICIPADO' : 'PAGADO',
  } })
}

/** Embarque CERRADO a la hora dada con un pedido entregado de `agua` pacas por ese repartidor. */
async function embarqueConEntrega(trabajadorId: string, instante: string, agua: number, numeroDia: number) {
  const e = await testPrisma.embarque.create({ data: { trabajadorId, estado: 'CERRADO', baseDinero: 0, numeroDia } })
  await fijar('Embarque', 'fecha', e.id, instante)
  const p = await pedido({ estadoEntrega: 'ENTREGADO' })
  await testPrisma.pedido.update({ where: { id: p.id }, data: {
    embarqueId: e.id, cPacaAguaEnt: agua, entregadoPorId: trabajadorId, entregadoAt: new Date(`${D}T22:00:00-05:00`),
  } })
  return e.id
}

describe('#746 — borde del día en comisiones, nómina, pedidos y demás', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
    clienteId = (await createTestCliente(`b746-${randomUUID().slice(0, 8)}`)).id
  })
  afterAll(disconnect)

  it('comisión del día: cuenta el embarque cerrado de las 23:59:59.999500 y no el de las 00:00 del día siguiente', async () => {
    const id = await repartidor('Rep borde 746 día')
    await embarqueConEntrega(id, ULTIMO, 3, 1)
    await embarqueConEntrega(id, MEDIANOCHE, 5, 1)
    const fila = (await comisionRepartidoresDelDia(testPrisma, D)).find((r) => r.trabajadorId === id)
    expect(fila?.entregasAgua).toBe(3)
    expect(fila?.total).toBe(3 * TARIFA_AGUA)
  })

  it('nómina de un día: comisión, pago de caja y descuento de las 23:59:59.999500 entran en ese día', async () => {
    const id = await repartidor('Rep borde 746 nómina')
    const embarqueId = await embarqueConEntrega(id, ULTIMO, 2, 1)
    const pago = await testPrisma.pagoComisionRepartidor.create({ data: { trabajadorId: id, fecha: new Date(`${D}T12:00:00-05:00`), monto: 400, offlineId: unico() } })
    await fijar('PagoComisionRepartidor', 'fecha', pago.id, ULTIMO)
    const desc = await testPrisma.descuentoRepartidor.create({ data: { embarqueId, trabajadorId: id, monto: 300, motivo: 'faltante 746' } })
    await fijar('DescuentoRepartidor', 'fecha', desc.id, ULTIMO)

    const res = await crearNomina(new NextRequest('http://localhost/api/nomina', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trabajadorId: id, fechaInicio: D, fechaFin: D, tipoCalculo: 'AUTO' }),
    }))
    expect(res.status).toBe(200)
    const n = await testPrisma.nomina.findFirstOrThrow({ where: { trabajadorId: id, estado: { not: 'ANULADA' } } })
    expect(Number(n.totalComisiones)).toBe(2 * TARIFA_AGUA)
    expect(Number(n.comisionPagadaCaja)).toBe(400)
    expect(Number(n.totalDescuentos)).toBe(300)
  })

  it('fiado al corte de un día pasado: el pedido de las 23:59:59.999500 cuenta; el de las 00:00 siguiente no', async () => {
    const p1 = await pedido({ estadoEntrega: 'ENTREGADO', total: 7000, saldo: 7000 })
    const p2 = await pedido({ estadoEntrega: 'ENTREGADO', total: 9000, saldo: 9000 })
    await fijar('Pedido', 'fecha', p1.id, ULTIMO)
    await fijar('Pedido', 'fecha', p2.id, MEDIANOCHE)
    const r = await resumirFiadoDeDiaPasado(testPrisma, D, { guardado: true })
    expect(r?.pendienteHoy).toBe(7000)
  })

  it('numeración diaria: un embarque de las 23:59:59.999500 ya ocupa su número y bloquea otro activo', async () => {
    const id = await repartidor('Rep borde 746 numeración')
    const e = await testPrisma.embarque.create({ data: { trabajadorId: id, estado: 'ABIERTO', baseDinero: 0, numeroDia: 4 } })
    await fijar('Embarque', 'fecha', e.id, ULTIMO)
    const enD = new Date(`${D}T08:00:00-05:00`)
    expect(await getNextNumeroDia(testPrisma, id, enD)).toBe(5)
    const repo = new PrismaEmbarqueRepository()
    expect((await repo.findByTrabajadorAndFecha(id, enD))?.id.value).toBe(e.id)
    const totalDelDia = await testPrisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT count(*) AS n FROM "Embarque" WHERE fecha >= $1::timestamptz AND fecha < $2::timestamptz`,
      `${D} 00:00:00-05`, `${D1} 00:00:00-05`)
    expect(await repo.getNextNumeroDia(enD)).toBe(Number(totalDelDia[0].n) + 1)
  })

  it('pedidos del cliente en un día: cuenta el de las 23:59:59.999500', async () => {
    const otro = (await createTestCliente(`b746c-${randomUUID().slice(0, 8)}`)).id
    const p = await testPrisma.pedido.create({ data: { clienteId: otro, canal: 'PUNTO', total: 1000, totalPagado: 1000, saldo: 0, estadoPago: 'ANTICIPADO' } })
    await fijar('Pedido', 'fecha', p.id, ULTIMO)
    expect(await new PrismaPedidoRepository().countByClienteAndDate(otro, new Date(`${D}T08:00:00-05:00`))).toBe(1)
  })

  it('GET /api/pedidos desde=hasta=D lista el de las 23:59:59.999500 y no el de las 00:00 siguiente', async () => {
    const otro = (await createTestCliente(`b746p-${randomUUID().slice(0, 8)}`)).id
    const u = await testPrisma.pedido.create({ data: { clienteId: otro, canal: 'PUNTO', total: 1000, totalPagado: 1000, saldo: 0, estadoPago: 'ANTICIPADO' } })
    const m = await testPrisma.pedido.create({ data: { clienteId: otro, canal: 'PUNTO', total: 1000, totalPagado: 1000, saldo: 0, estadoPago: 'ANTICIPADO' } })
    await fijar('Pedido', 'fecha', u.id, ULTIMO)
    await fijar('Pedido', 'fecha', m.id, MEDIANOCHE)
    const res = await listarPedidos(new NextRequest(`http://localhost/api/pedidos?desde=${D}&hasta=${D}&clienteId=${otro}&pageSize=100`))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { pedidos?: Array<{ id: string }>; data?: Array<{ id: string }> }
    const got = (body.pedidos ?? body.data ?? []).map((p) => p.id)
    expect(got).toContain(u.id)
    expect(got).not.toContain(m.id)
  })

  it('consulta «para hoy»: una entrega prometida a las 23:59:59.999500 de hoy es de hoy, no programada', async () => {
    const hoy = todayInBogota()
    const p = await pedido()
    await fijar('Pedido', 'fechaEntrega', p.id, `${hoy} 23:59:59.999500-05`)
    const contar = async (foco: string) => testPrisma.pedido.count({ where: { AND: [
      whereConsultaPedidos(leerFiltrosConsulta(new URLSearchParams(`foco=${foco}`), hoy)), { id: p.id },
    ] } })
    expect(await contar('paraHoy')).toBe(1)
    expect(await contar('programados')).toBe(0)
  })

  it('stock disponible: la carga de un embarque de hoy a las 23:59:59.999500 ya salió del almacén', async () => {
    const hoy = todayInBogota()
    const id = await repartidor('Rep borde 746 stock')
    const antes = (await getStockDisponible()).stock.BOLSA_AGUA
    const e = await testPrisma.embarque.create({ data: {
      trabajadorId: id, estado: 'ABIERTO', baseDinero: 0, numeroDia: 9,
      productos: { create: [{ producto: 'BOLSA_AGUA', cargadas: 7 }] },
    } })
    await fijar('Embarque', 'fecha', e.id, `${hoy} 23:59:59.999500-05`)
    expect((await getStockDisponible()).stock.BOLSA_AGUA).toBe(antes - 7)
  })

  it('Reportes desde=hasta=D: cuenta el pedido de las 23:59:59.999500 y no el de las 00:00 siguiente', async () => {
    const dia = '2026-09-17'
    const otro = (await createTestCliente(`b746r-${randomUUID().slice(0, 8)}`)).id
    const u = await testPrisma.pedido.create({ data: { clienteId: otro, canal: 'PUNTO', total: 4321, totalPagado: 4321, saldo: 0, estadoPago: 'ANTICIPADO' } })
    const m = await testPrisma.pedido.create({ data: { clienteId: otro, canal: 'PUNTO', total: 1234, totalPagado: 1234, saldo: 0, estadoPago: 'ANTICIPADO' } })
    await fijar('Pedido', 'fecha', u.id, `${dia} 23:59:59.999500-05`)
    await fijar('Pedido', 'fecha', m.id, '2026-09-18 00:00:00-05')
    const html = renderToStaticMarkup(await ReportesPage({ searchParams: Promise.resolve({ start: dia, end: dia }) }))
    const cop = (v: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(v)
    expect(html).toContain(cop(4321))
  })

  it('planificador: el pedido de las 23:59:59.999500 es elegible y el repartidor con embarque activo a esa hora no está libre', async () => {
    const dia = '2026-09-16'
    const p = await pedido()
    await fijar('Pedido', 'fecha', p.id, `${dia} 23:59:59.999500-05`)
    const id = await repartidor('Rep borde 746 plan')
    const e = await testPrisma.embarque.create({ data: { trabajadorId: id, estado: 'ABIERTO', baseDinero: 0, numeroDia: 1 } })
    await fijar('Embarque', 'fecha', e.id, `${dia} 23:59:59.999500-05`)
    const datos = await new PrismaPlanificadorRepository().cargarDatos(dia)
    expect(datos.candidatos.map((c) => c.pedidoId)).toContain(p.id)
    expect(datos.repartidoresDisponibles.map((r) => r.id)).not.toContain(id)
  })

  it('historial de Producción desde=hasta=D: incluye el turno de las 23:59:59.999500', async () => {
    const id = (await testPrisma.trabajador.create({ data: { nombre: 'Sellador 746', rol: 'SELLADOR', tipoPago: 'COMISION' } })).id
    const pr = await testPrisma.produccion.create({ data: { trabajadorId: id, turno: 'NOCHE' } })
    await fijar('Produccion', 'fecha', pr.id, ULTIMO)
    const f = construirFiltroProduccion(new URLSearchParams(`desde=${D}&hasta=${D}&trabajadorId=${id}`), D1)
    expect(f.ok).toBe(true)
    if (!f.ok) return
    expect(await testPrisma.produccion.count({ where: f.where })).toBe(1)
  })
})
