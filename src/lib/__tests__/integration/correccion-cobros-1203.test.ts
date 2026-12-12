// @tests #1203 — corrección de los cobros que, antes del arreglo, pagaron el pedido del día aunque el cliente debía
// pedidos más antiguos. Se reproduce el error con la función apagada, se corre `scripts/correccion-1203/aplicar.sql`
// y se comprueba: el reparto queda como lo haría el arreglo, el pago original no se toca, la caja del día no cambia,
// el verificador de integridad no encuentra nada y una segunda corrida no escribe nada. Postgres real, handlers REALES.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'crypto'
import { readFileSync } from 'fs'
import path from 'path'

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

const SQL = readFileSync(path.join(process.cwd(), 'scripts/correccion-1203/aplicar.sql'), 'utf8')

let adminId: string
let repartidorId: string
let contador = 0
const unico = () => `corr-${randomUUID()}`
const manana = () => new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

async function nuevoCliente() {
  contador += 1
  return (await testPrisma.cliente.create({
    data: { nombre: `Cliente Corr ${contador}`, telefono: `31300${String(contador).padStart(5, '0')}`, direccion: 'Calle 9', barrio: 'Centro', limitePedidosFiados: 20, activo: true },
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

async function fiado(clienteId: string, cant = 10) {
  const id = await crearPedido(clienteId, cant)
  expect((await entregar(id, { promesaPagoFecha: manana() }, cant)).status).toBe(200)
  return id
}

const pedido = (id: string) => testPrisma.pedido.findUniqueOrThrow({ where: { id } })
const saldo = async (id: string) => Number((await pedido(id)).saldo)
const totalDe = async (id: string) => Number((await pedido(id)).total)

interface FilaPlan { caso: number; pagoId: string; clienteId: string; pedidoDiaId: string; montoPago: number; orden: number; pedidoViejoId: string; saldoViejo: number; monto: number }

/** Reparto por antigüedad, como el arreglo: lo más antiguo primero, hasta donde alcance el dinero. */
async function planDe(caso: number, clienteId: string, pedidoDiaId: string, pagoId: string, montoPago: number): Promise<FilaPlan[]> {
  const dia = await pedido(pedidoDiaId)
  const viejos = await testPrisma.pedido.findMany({
    where: { clienteId, saldo: { gt: 0 }, id: { not: pedidoDiaId }, OR: [{ fecha: { lt: dia.fecha } }, { fecha: dia.fecha, numero: { lt: dia.numero } }] },
    orderBy: [{ fecha: 'asc' }, { numero: 'asc' }],
  })
  let resto = montoPago
  const filas: FilaPlan[] = []
  for (const v of viejos) {
    if (resto <= 0) break
    const m = Math.min(resto, Number(v.saldo))
    filas.push({ caso, pagoId, clienteId, pedidoDiaId, montoPago, orden: filas.length + 1, pedidoViejoId: v.id, saldoViejo: Number(v.saldo), monto: m })
    resto -= m
  }
  return filas
}

async function correr(plan: FilaPlan[]) {
  await testPrisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`CREATE TEMP TABLE plan_1203 (caso int, pago_id text, cliente_id text, pedido_dia_id text, monto_pago numeric,
      orden int, pedido_viejo_id text, saldo_viejo numeric, monto numeric) ON COMMIT DROP`)
    await tx.$executeRawUnsafe(`CREATE TEMP TABLE param_1203 (autorizado_por text, motivo text) ON COMMIT DROP`)
    for (const f of plan) {
      await tx.$executeRaw`INSERT INTO plan_1203 VALUES (${f.caso}, ${f.pagoId}, ${f.clienteId}, ${f.pedidoDiaId}, ${f.montoPago}::numeric,
        ${f.orden}, ${f.pedidoViejoId}, ${f.saldoViejo}::numeric, ${f.monto}::numeric)`
    }
    await tx.$executeRaw`INSERT INTO param_1203 VALUES (${adminId}, ${'Corrección #1203: el cobro debía pagar primero el fiado más antiguo'})`
    await tx.$executeRawUnsafe(SQL)
  }, { timeout: 60_000 })
}

async function cajaDelCierre() {
  await testPrisma.cierreDia.deleteMany({})
  const req = { nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest
  const res = await cierreGet(req)
  expect(res.status).toBe(200)
  const body = await res.json()
  const c = body.cierre ?? body
  // Dinero recibido en el día, efectivo que debe haber en la caja y medios digitales. (El renglón `efectivo` solo,
  // que es el de las ventas, sí cambia: parte del dinero pasa de «venta del día» a «cobro de cartera».)
  const r = (n: unknown) => Math.round(Number(n) * 100) / 100
  return { total: r(Number(c.cobroVentasHoy) + Number(c.cobroCartera)), efectivoCaja: r(c.cobroEfectivoHoy), digital: r(c.cobroDigitalHoy), netoCaja: r(c.netoCaja) }
}

async function violaciones(ids: string[]): Promise<string[]> {
  const numeros = new Set((await testPrisma.pedido.findMany({ where: { id: { in: ids } }, select: { numero: true } })).map((p) => p.numero))
  const reporte = await verificarIntegridad(testPrisma, { maxMuestras: 5000 })
  return reporte.reglas.filter((r) => r.id !== 'V11').flatMap((r) => r.hallazgos.filter((h) => h.numero !== null && numeros.has(h.numero)).map((h) => `${r.id}#${h.numero}`))
}

async function cobrosDelDia() {
  const desde = startOfDayInBogota(hoy())
  return leerCobrosPeriodo(testPrisma, desde, new Date(desde.getTime() + 86_400_000))
}

async function huella(clienteId: string) {
  const ped = await testPrisma.pedido.findMany({ where: { clienteId }, orderBy: { numero: 'asc' }, select: { numero: true, totalPagado: true, saldo: true, estadoPago: true } })
  const [pagos, abonos, correcciones, proyecciones] = await Promise.all([
    testPrisma.pago.count({ where: { pedido: { clienteId } } }), testPrisma.abono.count({ where: { clienteId } }),
    testPrisma.correccionAbono.count(), testPrisma.receivableEntry.count({ where: { clienteId } }),
  ])
  return JSON.stringify({ ped, pagos, abonos, correcciones, proyecciones })
}

describe('#1203 — corrección de cobros que pagaron el pedido del día antes que el fiado más antiguo (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    repartidorId = (await testPrisma.trabajador.create({ data: { nombre: 'Andrés Corr', rol: 'REPARTIDOR', usaMoto: true } })).id
    await testPrisma.config.upsert({ where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE }, create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor: 'true' }, update: { valor: 'true' } })
  })
  afterAll(async () => { await disconnect() })
  beforeEach(async () => {
    vi.unstubAllEnvs()
    mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' })
  })

  it('una deuda pequeña: la paga, el pedido del día queda debiendo esa diferencia, el pago original no cambia y la caja tampoco', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c, 1)
    const tv = await totalDe(viejo)
    // Antes del arreglo (función apagada): el pedido del día se paga completo, como pasó en producción.
    const hoyId = await crearPedido(c)
    const th = await totalDe(hoyId)
    vi.stubEnv('COBRO_ENTREGA_FIFO', 'false')
    expect((await entregar(hoyId, { recibioDinero: 'REPARTIDOR', pagos: [{ metodo: 'EFECTIVO', monto: th }] })).status).toBe(200)
    vi.unstubAllEnvs()
    const [original] = await testPrisma.pago.findMany({ where: { pedidoId: hoyId } })
    expect(await saldo(hoyId)).toBe(0)
    expect(await saldo(viejo)).toBe(tv)
    const cajaAntes = await cajaDelCierre()

    await correr(await planDe(1, c, hoyId, original.id, th))

    expect(await saldo(viejo)).toBe(0)
    expect((await pedido(viejo)).estadoPago).toBe('PAGADO')
    expect(await saldo(hoyId)).toBe(tv)
    expect((await pedido(hoyId)).estadoPago).toBe('PARCIAL')
    // El pago original queda intacto; la corrección se ancla a él.
    const igual = await testPrisma.pago.findUniqueOrThrow({ where: { id: original.id } })
    expect(Number(igual.monto)).toBe(th)
    expect(igual.pedidoId).toBe(hoyId)
    const corr = await testPrisma.correccionAbono.findFirstOrThrow({ where: { pagoId: original.id } })
    expect(corr.tipo).toBe('FACTURA')
    expect(Number(corr.montoRevertido)).toBe(tv)
    // El pago nuevo lleva la misma hora de registro, medio, quién recibió y confirmación, con su abono espejo.
    const [nuevo] = await testPrisma.pago.findMany({ where: { pedidoId: viejo }, include: { abonoEspejo: true } })
    expect(Number(nuevo.monto)).toBe(tv)
    expect(nuevo.createdAt.toISOString()).toBe(original.createdAt.toISOString())
    expect(nuevo.metodo).toBe(original.metodo)
    expect(nuevo.recibidoPorId).toBe(original.recibidoPorId)
    expect(nuevo.recibidoPorId).toBe(repartidorId)
    expect(nuevo.confirmacion).toBe(original.confirmacion)
    expect(Number(nuevo.abonoEspejo?.monto)).toBe(tv)
    // Facturas al día con sus pedidos.
    const fv = await testPrisma.factura.findFirstOrThrow({ where: { pedidoId: viejo } })
    const fh = await testPrisma.factura.findFirstOrThrow({ where: { pedidoId: hoyId } })
    expect([Number(fv.saldo), fv.estado]).toEqual([0, 'PAGADA'])
    expect([Number(fh.saldo), fh.estado]).toEqual([tv, 'PARCIAL'])

    // La caja del día es la misma: la corrección resta lo que los pagos nuevos suman el mismo día.
    expect(await cajaDelCierre()).toEqual(cajaAntes)
    expect((await cobrosDelDia()).porConciliar).toEqual([])
    expect(await violaciones([viejo, hoyId])).toEqual([])
    const hist = await testPrisma.historial.findUniqueOrThrow({ where: { id: `correccion-1203:${original.id}` } })
    expect(JSON.parse(hist.datos).montoMovido).toBe(tv)
  })

  it('todo el dinero va a dos deudas viejas (como el caso de Jorge): el pedido del día queda debiendo todo', async () => {
    const c = await nuevoCliente()
    const v1 = await fiado(c)
    const v2 = await fiado(c)
    const [t1, t2] = [await totalDe(v1), await totalDe(v2)]
    const hoyId = await crearPedido(c, 20)
    const th = await totalDe(hoyId)
    expect(th).toBe(t1 + t2)
    vi.stubEnv('COBRO_ENTREGA_FIFO', 'false')
    expect((await entregar(hoyId, { recibioDinero: 'REPARTIDOR', pagos: [{ metodo: 'EFECTIVO', monto: th }] }, 20)).status).toBe(200)
    vi.unstubAllEnvs()
    const [original] = await testPrisma.pago.findMany({ where: { pedidoId: hoyId } })
    const cajaAntes = await cajaDelCierre()

    const plan = await planDe(2, c, hoyId, original.id, th)
    expect(plan.map((f) => [f.pedidoViejoId, f.monto])).toEqual([[v1, t1], [v2, t2]])
    await correr(plan)

    expect([await saldo(v1), await saldo(v2), await saldo(hoyId)]).toEqual([0, 0, th])
    expect((await pedido(hoyId)).estadoPago).toBe('PENDIENTE')
    expect((await testPrisma.factura.findFirstOrThrow({ where: { pedidoId: hoyId } })).estado).toBe('EMITIDA')
    expect(await cajaDelCierre()).toEqual(cajaAntes)
    expect(await violaciones([v1, v2, hoyId])).toEqual([])
  })

  it('el dinero no alcanza para la deuda vieja (como Luzdari): la paga en parte y el pedido del día queda debiendo todo', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c, 20)
    const tv = await totalDe(viejo)
    const hoyId = await crearPedido(c)
    const th = await totalDe(hoyId)
    vi.stubEnv('COBRO_ENTREGA_FIFO', 'false')
    expect((await entregar(hoyId, { recibioDinero: 'REPARTIDOR', pagos: [{ metodo: 'EFECTIVO', monto: th }] })).status).toBe(200)
    vi.unstubAllEnvs()
    const [original] = await testPrisma.pago.findMany({ where: { pedidoId: hoyId } })
    const cajaAntes = await cajaDelCierre()

    await correr(await planDe(3, c, hoyId, original.id, th))

    expect(await saldo(viejo)).toBe(tv - th)
    expect((await pedido(viejo)).estadoPago).toBe('PARCIAL')
    expect(await saldo(hoyId)).toBe(th)
    expect(await cajaDelCierre()).toEqual(cajaAntes)
    expect(await violaciones([viejo, hoyId])).toEqual([])
  })

  it('una segunda corrida se detiene sin escribir nada', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c, 1)
    const hoyId = await crearPedido(c)
    const th = await totalDe(hoyId)
    vi.stubEnv('COBRO_ENTREGA_FIFO', 'false')
    expect((await entregar(hoyId, { recibioDinero: 'REPARTIDOR', pagos: [{ metodo: 'EFECTIVO', monto: th }] })).status).toBe(200)
    vi.unstubAllEnvs()
    const [original] = await testPrisma.pago.findMany({ where: { pedidoId: hoyId } })
    const plan = await planDe(4, c, hoyId, original.id, th)
    await correr(plan)
    const antes = await huella(c)
    await expect(correr(plan)).rejects.toThrow(/ya fue corregido/)
    expect(await huella(c)).toBe(antes)
    void viejo
  })

  it('si algo cambió desde la simulación (la deuda vieja recibió un pago), se detiene y no escribe nada', async () => {
    const c = await nuevoCliente()
    const viejo = await fiado(c, 1)
    const hoyId = await crearPedido(c)
    const th = await totalDe(hoyId)
    vi.stubEnv('COBRO_ENTREGA_FIFO', 'false')
    expect((await entregar(hoyId, { recibioDinero: 'REPARTIDOR', pagos: [{ metodo: 'EFECTIVO', monto: th }] })).status).toBe(200)
    vi.unstubAllEnvs()
    const [original] = await testPrisma.pago.findMany({ where: { pedidoId: hoyId } })
    const plan = await planDe(5, c, hoyId, original.id, th)
    const otra = plan.map((f) => ({ ...f, saldoViejo: f.saldoViejo + 1000 }))
    const antes = await huella(c)
    await expect(correr(otra)).rejects.toThrow(/la deuda #\d+ cambió/)
    expect(await huella(c)).toBe(antes)
    void viejo
  })
})
