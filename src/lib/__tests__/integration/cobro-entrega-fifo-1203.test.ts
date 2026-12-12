// @tests #1203 — la oficina registra una entrega de un cliente que ya debía otros pedidos:
// el dinero paga primero lo más antiguo (como «Cobrar fiado»), lo que sobra queda como saldo a favor,
// y el cierre del día suma exactamente el dinero recibido. Postgres real, handlers REALES.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'crypto'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST as entregaOficina } from '@/app/api/pedidos/[id]/gestion-admin/entrega/route'
import { GET as prepararGet, POST as pagarFiado } from '@/app/api/pedidos/pagar-fiado/route'
import { GET as cierreGet } from '@/app/api/cierre/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { verificarIntegridad } from '@/lib/integridad/verificar'
import { leerCobrosPeriodo } from '@/lib/cobros-periodo'
import { startOfDayInBogota } from '@/lib/date-helpers'
import { CLAVE_GESTION_ADMIN_SIN_EMBARQUE } from '@/lib/gestion-admin'

let adminId: string
let repartidorId: string
let contador = 0
const unico = () => `fifo-${randomUUID()}`
const manana = () => new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

async function nuevoCliente() {
  contador += 1
  return (await testPrisma.cliente.create({
    data: { nombre: `Cliente FIFO ${contador}`, telefono: `31200${String(contador).padStart(5, '0')}`, direccion: 'Calle 9', barrio: 'Centro', limitePedidosFiados: 20, activo: true },
  })).id
}

async function crearPedido(clienteId: string, cant = 10) {
  const { pedido } = await crearPedidoUseCase.execute({
    clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', items: [{ producto: 'PACA_AGUA', cantidad: cant }],
    pagos: [], createdById: adminId, createdByRole: 'ADMIN', offlineId: unico(),
  })
  return pedido.id
}

async function entregar(pedidoId: string, body: Record<string, unknown>, cant = 10) {
  const req = new NextRequest(`http://localhost/api/pedidos/${pedidoId}/gestion-admin/entrega`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offlineId: unico(), repartidorId, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: cant }], ...body }),
  })
  const res = await entregaOficina(req, { params: Promise.resolve({ id: pedidoId }) })
  return { status: res.status, body: (await res.json()) as Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Un pedido entregado desde la oficina sin dinero: queda fiado con promesa. */
async function fiado(clienteId: string, cant = 10) {
  const id = await crearPedido(clienteId, cant)
  const r = await entregar(id, { promesaPagoFecha: manana() }, cant)
  expect(r.status).toBe(200)
  return id
}

const pedido = (id: string) => testPrisma.pedido.findUniqueOrThrow({ where: { id } })
const saldo = async (id: string) => Number((await pedido(id)).saldo)
const totalDe = async (id: string) => Number((await pedido(id)).total)
const pagosDe = (id: string) => testPrisma.pago.findMany({ where: { pedidoId: id }, orderBy: { createdAt: 'asc' } })

async function violaciones(ids: string[]): Promise<string[]> {
  const numeros = new Set((await testPrisma.pedido.findMany({ where: { id: { in: ids } }, select: { numero: true } })).map((p) => p.numero))
  const reporte = await verificarIntegridad(testPrisma, { maxMuestras: 5000 })
  return reporte.reglas.filter((r) => r.id !== 'V11').flatMap((r) => r.hallazgos.filter((h) => h.numero !== null && numeros.has(h.numero)).map((h) => `${r.id}#${h.numero}`))
}

/** Dinero que el cierre del día cuenta como recibido: ventas de hoy + cartera (incluye saldo a favor). */
async function cajaDelCierre() {
  await testPrisma.cierreDia.deleteMany({})
  const req = { nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest
  const res = await cierreGet(req)
  expect(res.status).toBe(200)
  const body = await res.json()
  const c = body.cierre ?? body
  return Math.round((Number(c.cobroVentasHoy) + Number(c.cobroCartera)) * 100) / 100
}

async function cobrosDelDia() {
  const desde = startOfDayInBogota(hoy())
  return leerCobrosPeriodo(testPrisma, desde, new Date(desde.getTime() + 86_400_000))
}

async function interruptor(valor: string) {
  await testPrisma.config.upsert({ where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE }, create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor }, update: { valor } })
}

describe('#1203 — cobro de la entrega de oficina, del fiado más antiguo al más nuevo (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    repartidorId = (await testPrisma.trabajador.create({ data: { nombre: 'Andrés FIFO', rol: 'REPARTIDOR', usaMoto: true } })).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(async () => {
    vi.unstubAllEnvs()
    mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' })
    await interruptor('true')
  })

  it('caso A: el dinero paga el fiado más antiguo primero; el pedido de hoy queda fiado con promesa', async () => {
    const c = await nuevoCliente()
    const viejo1 = await fiado(c)
    const viejo2 = await fiado(c)
    const hoyId = await crearPedido(c)
    const [t1, t2, th] = [await totalDe(viejo1), await totalDe(viejo2), await totalDe(hoyId)]
    const monto = t1 + 3000
    const cajaAntes = await cajaDelCierre()

    // Sin promesa se rechaza: el pedido de hoy quedaría debiendo todo.
    expect((await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto }] })).body.error.code).toBe('PROMESA_REQUERIDA')
    expect(await testPrisma.pago.count({ where: { pedido: { clienteId: c } } })).toBe(0)

    const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto }], promesaPagoFecha: manana() })
    expect(r.status).toBe(200)
    expect(await saldo(viejo1)).toBe(0)
    expect(await saldo(viejo2)).toBe(t2 - 3000)
    expect(await saldo(hoyId)).toBe(th)
    expect((await pagosDe(viejo1)).map((p) => Number(p.monto))).toEqual([t1])
    expect((await pagosDe(viejo2)).map((p) => Number(p.monto))).toEqual([3000])
    expect(await pagosDe(hoyId)).toEqual([])
    expect((await pedido(hoyId)).estadoEntrega).toBe('ENTREGADO')
    expect((await pedido(viejo1)).estadoPago).toBe('PAGADO')
    // El pago queda con quien lo recibió (la oficina) como cualquier cobro de la oficina.
    expect((await pagosDe(viejo1))[0].recibidoPorId).toBeNull()

    expect(await violaciones([viejo1, viejo2, hoyId])).toEqual([])
    expect((await cobrosDelDia()).porConciliar).toEqual([])
    expect(Math.round(((await cajaDelCierre()) - cajaAntes) * 100) / 100).toBe(monto)
  })

  it('caso B: lo que sobra después de pagar todo queda como saldo a favor y el cierre lo cuenta una vez', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const hoyId = await crearPedido(c)
    const deuda = (await totalDe(viejo)) + (await totalDe(hoyId))
    const monto = deuda + 12000
    const cajaAntes = await cajaDelCierre()

    const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto: monto - 2000 }, { metodo: 'NEQUI', monto: 2000 }] })
    expect(r.status).toBe(200)
    expect(await saldo(viejo)).toBe(0)
    expect(await saldo(hoyId)).toBe(0)
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: c } })).saldoFavor)).toBe(12000)
    const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId: c } })
    expect(ingresos.reduce((s, i) => s + Number(i.monto), 0)).toBe(12000)

    expect(await violaciones([viejo, hoyId])).toEqual([])
    expect((await cobrosDelDia()).porConciliar).toEqual([])
    expect(Math.round(((await cajaDelCierre()) - cajaAntes) * 100) / 100).toBe(monto)
  })

  it('el pedido de hoy se paga antes que un fiado más nuevo', async () => {
    const c = await nuevoCliente()
    const hoyId = await crearPedido(c)
    const nuevo = await fiado(c)
    const th = await totalDe(hoyId)
    const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto: th + 1000 }] })
    expect(r.status).toBe(200)
    expect(await saldo(hoyId)).toBe(0)
    expect(await saldo(nuevo)).toBe((await totalDe(nuevo)) - 1000)
    expect(await violaciones([hoyId, nuevo])).toEqual([])
  })

  it('reintento con la misma clave: no duplica ningún pago ni el saldo a favor', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const hoyId = await crearPedido(c)
    const monto = (await totalDe(viejo)) + (await totalDe(hoyId)) + 5000
    const cuerpo = { offlineId: unico(), recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto }] }
    expect((await entregar(hoyId, cuerpo)).status).toBe(200)
    const segundo = await entregar(hoyId, cuerpo)
    expect(segundo.status).toBe(200)
    expect(segundo.body.deduped).toBe(true)
    expect(await testPrisma.pago.count({ where: { pedido: { clienteId: c } } })).toBe(2)
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: c } })).saldoFavor)).toBe(5000)
  })

  it('la consulta de la pantalla separa las deudas anteriores y posteriores del pedido que se entrega', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const hoyId = await crearPedido(c)
    const nuevo = await fiado(c)
    const res = await prepararGet(new NextRequest(`http://localhost/api/pedidos/pagar-fiado?clienteId=${c}&entregaPedidoId=${hoyId}`))
    expect(res.status).toBe(200)
    const { preparacionEntrega: p } = await res.json()
    expect(p.activo).toBe(true)
    expect(p.anteriores.map((d: { id: string }) => d.id)).toEqual([viejo])
    expect(p.posteriores.map((d: { id: string }) => d.id)).toEqual([nuevo])
  })

  it('regresión: sin otras deudas, el cobro mayor que lo debido se sigue rechazando y no queda nada a medias', async () => {
    const c = await nuevoCliente()
    const id = await crearPedido(c)
    const r = await entregar(id, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto: (await totalDe(id)) + 1000 }] })
    expect(r.status).toBe(422)
    expect(r.body.error.code).toBe('PAGO_EXCEDE_SALDO')
    expect(await pagosDe(id)).toEqual([])
    expect((await pedido(id)).estadoEntrega).not.toBe('ENTREGADO')
  })

  it('regresión: con la función apagada (COBRO_ENTREGA_FIFO=false) el dinero va al pedido de hoy como antes', async () => {
    vi.stubEnv('COBRO_ENTREGA_FIFO', 'false')
    const c = await nuevoCliente()
    const viejo = await fiado(c)
    const hoyId = await crearPedido(c)
    const th = await totalDe(hoyId)
    const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto: th }] })
    expect(r.status).toBe(200)
    expect(await saldo(hoyId)).toBe(0)
    expect(await saldo(viejo)).toBe(await totalDe(viejo))
    const res = await prepararGet(new NextRequest(`http://localhost/api/pedidos/pagar-fiado?clienteId=${c}&entregaPedidoId=${hoyId}`))
    expect((await res.json()).preparacionEntrega.activo).toBe(false)
  })

  it('regresión «Cobrar fiado» (Fiados): sigue pagando del más antiguo, con sobrante a saldo a favor y el cierre igual al dinero', async () => {
    const c = await nuevoCliente()
    const a = await fiado(c)
    const b = await fiado(c)
    const deuda = (await totalDe(a)) + (await totalDe(b))
    const cajaAntes = await cajaDelCierre()
    const res = await pagarFiado(new NextRequest('http://localhost/api/pedidos/pagar-fiado', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clienteId: c, monto: deuda + 4000, metodo: 'EFECTIVO', offlineId: unico() }),
    }))
    expect(res.status).toBe(200)
    expect(await saldo(a)).toBe(0)
    expect(await saldo(b)).toBe(0)
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: c } })).saldoFavor)).toBe(4000)
    expect(await violaciones([a, b])).toEqual([])
    expect((await cobrosDelDia()).porConciliar).toEqual([])
    expect(Math.round(((await cajaDelCierre()) - cajaAntes) * 100) / 100).toBe(deuda + 4000)
  })

  it('regresión: una entrega de oficina sin otras deudas suma al cierre exactamente lo recibido', async () => {
    const c = await nuevoCliente()
    const id = await crearPedido(c)
    const total = await totalDe(id)
    const cajaAntes = await cajaDelCierre()
    expect((await entregar(id, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto: total }] })).status).toBe(200)
    expect(Math.round(((await cajaDelCierre()) - cajaAntes) * 100) / 100).toBe(total)
  })
})
