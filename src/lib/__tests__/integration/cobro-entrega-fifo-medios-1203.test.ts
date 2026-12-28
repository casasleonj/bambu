import { verificarConsumoBonoPago } from '@/lib/bono-saldo-favor'
// @tests #1203 — medios distintos al efectivo en la entrega de oficina con fiados anteriores:
// cada pago conserva su medio y su confirmación, y el efectivo de la caja solo cambia por el efectivo recibido.
// Postgres real, handlers REALES.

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

async function violaciones(ids: string[]): Promise<string[]> {
  const numeros = new Set((await testPrisma.pedido.findMany({ where: { id: { in: ids } }, select: { numero: true } })).map((p) => p.numero))
  const reporte = await verificarIntegridad(testPrisma, { maxMuestras: 5000 })
  return reporte.reglas.filter((r) => r.id !== 'V11').flatMap((r) => r.hallazgos.filter((h) => h.numero !== null && numeros.has(h.numero)).map((h) => `${r.id}#${h.numero}`))
}

async function cobrosDelDia() {
  const desde = startOfDayInBogota(hoy())
  return leerCobrosPeriodo(testPrisma, desde, new Date(desde.getTime() + 86_400_000))
}

async function interruptor(valor: string) {
  await testPrisma.config.upsert({ where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE }, create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor }, update: { valor } })
}

/** Cifras del cierre del día (sin cierre guardado): dinero total, efectivo de caja, digital y por confirmar. */
async function cierre() {
  await testPrisma.cierreDia.deleteMany({})
  const req = { nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest
  const res = await cierreGet(req)
  expect(res.status).toBe(200)
  const body = await res.json()
  const c = body.cierre ?? body
  const r2 = (n: unknown) => Math.round(Number(n) * 100) / 100
  return { total: r2(Number(c.cobroVentasHoy) + Number(c.cobroCartera)), efectivo: r2(c.cobroEfectivoHoy),
    digital: r2(c.cobroDigitalHoy), porConfirmar: r2(c.cobroPorConfirmarHoy) }
}
const delta = (a: Awaited<ReturnType<typeof cierre>>, b: Awaited<ReturnType<typeof cierre>>) => ({
  total: Math.round((b.total - a.total) * 100) / 100, efectivo: Math.round((b.efectivo - a.efectivo) * 100) / 100,
  digital: Math.round((b.digital - a.digital) * 100) / 100, porConfirmar: Math.round((b.porConfirmar - a.porConfirmar) * 100) / 100 })
const pagosDelCliente = (c: string) => testPrisma.pago.findMany({ where: { pedido: { clienteId: c } }, orderBy: [{ createdAt: 'asc' }, { monto: 'asc' }] })
const abonosDe = (pagoIds: string[]) => testPrisma.abono.findMany({ where: { pagoOrigenId: { in: pagoIds } } })

describe('#1203 — otros medios de pago en la entrega de oficina con fiados anteriores (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    repartidorId = (await testPrisma.trabajador.create({ data: { nombre: 'Andrés Medios', rol: 'REPARTIDOR', usaMoto: true } })).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(async () => {
    vi.unstubAllEnvs()
    mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' })
    await interruptor('true')
    await testPrisma.config.deleteMany({ where: { clave: 'METODOS_REQUIEREN_CONFIRMACION' } })
  })

  for (const metodo of ['NEQUI', 'TRANSFERENCIA', 'DAVIPLATA'] as const) {
    it(`${metodo} solo: paga el fiado más antiguo con ${metodo}, queda por confirmar y el efectivo de la caja no cambia`, async () => {
      const c = await nuevoCliente()
      const viejo1 = await fiado(c)
      const viejo2 = await fiado(c)
      const hoyId = await crearPedido(c)
      const [t1, t2, th] = [await totalDe(viejo1), await totalDe(viejo2), await totalDe(hoyId)]
      const monto = t1 + 3000
      const antes = await cierre()

      const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo, monto }], promesaPagoFecha: manana() })
      expect(r.status).toBe(200)
      expect(await saldo(viejo1)).toBe(0)
      expect(await saldo(viejo2)).toBe(t2 - 3000)
      expect(await saldo(hoyId)).toBe(th)

      const pagos = await pagosDelCliente(c)
      expect(pagos.map((p) => [p.pedidoId, p.metodo, Number(p.monto), p.confirmacion])).toEqual([
        [viejo1, metodo, t1, 'REPORTADO'], [viejo2, metodo, 3000, 'REPORTADO']])
      expect(pagos.every((p) => p.metodo !== 'EFECTIVO')).toBe(true)
      // El abono espejo de cada deuda lleva el mismo medio.
      expect((await abonosDe(pagos.map((p) => p.id))).map((a) => a.metodoPago).sort()).toEqual([metodo, metodo])

      expect(delta(antes, await cierre())).toEqual({ total: monto, efectivo: 0, digital: monto, porConfirmar: monto })
      expect(await violaciones([viejo1, viejo2, hoyId])).toEqual([])
      expect((await cobrosDelDia()).porConciliar).toEqual([])
    })
  }

  it('efectivo + Nequi en el mismo cobro: cada parte conserva su medio y el efectivo de la caja sube solo lo recibido en efectivo', async () => {
    const c = await nuevoCliente()
    const viejo1 = await fiado(c)
    const viejo2 = await fiado(c)
    const hoyId = await crearPedido(c)
    const [t1, t2, th] = [await totalDe(viejo1), await totalDe(viejo2), await totalDe(hoyId)]
    const efectivo = t1 - 2000
    const nequi = 5000
    const antes = await cierre()

    const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'EFECTIVO', monto: efectivo }, { metodo: 'NEQUI', monto: nequi }],
      promesaPagoFecha: manana() })
    expect(r.status).toBe(200)
    // Lo más antiguo primero: el efectivo cubre casi todo #1, Nequi termina #1 y sigue a #2.
    expect(await saldo(viejo1)).toBe(0)
    expect(await saldo(viejo2)).toBe(t2 - 3000)
    expect(await saldo(hoyId)).toBe(th)
    const pagos = await pagosDelCliente(c)
    const resumen = pagos.map((p) => [p.pedidoId, p.metodo, Number(p.monto), p.confirmacion])
    expect(resumen).toEqual(expect.arrayContaining([
      [viejo1, 'EFECTIVO', efectivo, 'CONFIRMADO'], [viejo1, 'NEQUI', 2000, 'REPORTADO'], [viejo2, 'NEQUI', 3000, 'REPORTADO']]))
    expect(resumen).toHaveLength(3)

    expect(delta(antes, await cierre())).toEqual({ total: efectivo + nequi, efectivo, digital: nequi, porConfirmar: nequi })
    expect(await violaciones([viejo1, viejo2, hoyId])).toEqual([])
    expect((await cobrosDelDia()).porConciliar).toEqual([])
  })

  it('Nequi con sobrante: el saldo a favor queda registrado como Nequi y el efectivo de la caja no cambia', async () => {
    const c = await nuevoCliente()
    const viejo1 = await fiado(c)
    const hoyId = await crearPedido(c)
    const deuda = (await totalDe(viejo1)) + (await totalDe(hoyId))
    const monto = deuda + 4000
    const antes = await cierre()

    const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'NEQUI', monto }] })
    expect(r.status).toBe(200)
    expect(await saldo(viejo1)).toBe(0)
    expect(await saldo(hoyId)).toBe(0)
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: c } })).saldoFavor)).toBe(4000)
    const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId: c } })
    expect(ingresos.map((i) => [i.metodo, Number(i.monto)])).toEqual([['NEQUI', 4000]])
    expect((await pagosDelCliente(c)).every((p) => p.metodo === 'NEQUI')).toBe(true)

    const d = delta(antes, await cierre())
    expect(d.efectivo).toBe(0)
    expect(d.total).toBe(monto)
    expect(await violaciones([viejo1, hoyId])).toEqual([])
    expect((await cobrosDelDia()).porConciliar).toEqual([])
  })

  it('si Nequi no requiere confirmación en la configuración, nace confirmado y sigue fuera del efectivo', async () => {
    await testPrisma.config.upsert({ where: { clave: 'METODOS_REQUIEREN_CONFIRMACION' },
      create: { clave: 'METODOS_REQUIEREN_CONFIRMACION', valor: 'TRANSFERENCIA' }, update: { valor: 'TRANSFERENCIA' } })
    const c = await nuevoCliente()
    const viejo1 = await fiado(c)
    const hoyId = await crearPedido(c)
    const t1 = await totalDe(viejo1)
    const antes = await cierre()

    const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'NEQUI', monto: t1 }], promesaPagoFecha: manana() })
    expect(r.status).toBe(200)
    expect((await pagosDelCliente(c)).map((p) => [p.pedidoId, p.metodo, p.confirmacion])).toEqual([[viejo1, 'NEQUI', 'CONFIRMADO']])
    expect(delta(antes, await cierre())).toEqual({ total: t1, efectivo: 0, digital: t1, porConfirmar: 0 })
  })

  it('regresión BONO: con un medio BONO el cobro no se reparte y sigue su camino de siempre', async () => {
    const c = await nuevoCliente()
    const viejo1 = await fiado(c)
    const hoyId = await crearPedido(c)
    const th = await totalDe(hoyId)
    await testPrisma.cliente.update({ where: { id: c }, data: { saldoFavor: th } })
    const t1 = await totalDe(viejo1)

    const r = await entregar(hoyId, { recibioDinero: 'OFICINA', pagos: [{ metodo: 'BONO', monto: th }] })
    expect(r.status).toBe(200)
    expect(await saldo(viejo1)).toBe(t1)
    expect(await saldo(hoyId)).toBe(0)
    const pagos = await pagosDelCliente(c)
    expect(pagos.map((p) => [p.pedidoId, p.metodo])).toEqual([[hoyId, 'BONO']])
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({where:{id:c}})).saldoFavor)).toBe(0)
    expect(await verificarConsumoBonoPago(testPrisma,{...pagos[0],clienteId:c})).toBe(true)
  })
})
