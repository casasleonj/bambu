// @tests #1224 fase 2 — un cobro registrado al CERRAR el embarque va al fiado más antiguo del cliente (como la hoja
// del repartidor y la oficina), cada abono queda con el embarque y con quién recibió el dinero, lo que sobra queda
// como saldo a favor con el mismo rastro, y la caja del embarque suma exactamente lo recibido. También: lo que la
// hoja ya registró se lee por pedido sin contarlo dos veces. Use case REAL del cierre, Postgres real. Datos sintéticos.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: () => {},
  revalidatePath: () => {},
}))

const authUser: { id: string; role: string } = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: authUser })),
  requireRole: vi.fn(async () => ({ user: authUser })),
  requireOwnership: vi.fn(async () => true),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => ({})) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { coleccionarPagosDeMision } from '@/modules/embarques/application/use-cases/cerrar-embarque-caja.helper'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { leerRecibidoMision } from '@/lib/cierre-recibido-ruta'

const FLAG_ENTREGA_VIVA = 'EMBARQUE_ENTREGA_VIVA_DESDE'
const PRECIO = 1_000
const SIN_ENTREGA = { cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }

let userId: string
let trabajadorId: string
let clienteId: string

async function embarqueEnRuta(cargadas = 100) {
  const embarque = await testPrisma.embarque.create({ data: { trabajadorId, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0 } })
  await testPrisma.embarqueProducto.create({ data: { embarqueId: embarque.id, producto: 'PACA_AGUA', cargadas } })
  return embarque
}

async function pedidoEnRuta(embarqueId: string, cant: number, opts: { promesa?: boolean } = {}) {
  const total = PRECIO * cant
  const pedido = await testPrisma.pedido.create({
    data: {
      clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total, totalPagado: 0, saldo: total,
      estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'PENDIENTE', embarqueId,
      promesaPagoFecha: opts.promesa ? new Date(Date.now() + 3 * 86_400_000) : null,
      cPacaAguaPed: cant, precioPacaAgua: PRECIO,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: cant, cantEntrega: 0, precio: PRECIO, subtotal: total }] },
    },
  })
  await testPrisma.factura.create({
    data: {
      numero: `FAC-${Math.random().toString(36).slice(2, 11)}`,
      clienteId, pedidoId: pedido.id, subtotal: total, total, saldo: total, montoPagado: 0, estado: 'EMITIDA',
    },
  })
  return pedido
}

function req(body: unknown) {
  return { json: async () => body } as unknown as import('next/server').NextRequest
}

/** Entrega desde la hoja del repartidor (handler real de la fase 1). */
async function entregarEnHoja(pedidoId: string, embarqueId: string, cant: number, pagos: Array<{ metodo: string; monto: number }>) {
  const { POST } = await import('@/app/api/pedidos/[id]/entrega/route')
  const body = {
    itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: cant }], pagos, embarqueId, embarqueEntregaId: embarqueId,
    offlineId: `ruta-${Math.random().toString(36).slice(2, 10)}`,
  }
  const rolAntes = authUser.role
  authUser.role = 'REPARTIDOR'
  process.env[FLAG_ENTREGA_VIVA] = '2000-01-01T00:00:00.000Z'
  try {
    const res = await POST(req(body), { params: Promise.resolve({ id: pedidoId }) })
    return { status: res.status, body: await res.json() }
  } finally {
    authUser.role = rolAntes
  }
}

/** Un fiado anterior: entregado en ruta sin dinero, con la deuda aceptada por la oficina. */
async function fiadoAnterior(cant: number) {
  const emb = await embarqueEnRuta()
  const p = await pedidoEnRuta(emb.id, cant, { promesa: true })
  const r = await entregarEnHoja(p.id, emb.id, cant, [])
  expect(r.status).toBe(200)
  delete process.env[FLAG_ENTREGA_VIVA]
  return p.id
}

function cerrar(embarqueId: string, pedidos: Array<{ pedidoId: string; cant: number; pagos: Array<{ metodo: string; monto: number }> }>) {
  const uc = new CerrarEmbarqueUseCase(
    new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(), new PrismaEmbarqueProductoRepository(),
    new PrismaTransactionManager(), userId, 'ADMIN',
  )
  return uc.execute({
    id: embarqueId,
    pedidos: pedidos.map((p) => ({
      pedidoId: p.pedidoId, entregado: 'COMPLETO' as const, productosEntregados: { ...SIN_ENTREGA, cPacaAguaEnt: p.cant }, pagos: p.pagos,
    })),
    gastos: [],
    dineroEntregado: 0,
  })
}

const saldo = async (id: string) => Number((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).saldo)
const pagosDe = (id: string) => testPrisma.pago.findMany({ where: { pedidoId: id }, orderBy: { createdAt: 'asc' } })
const cajaDelEmbarque = async (embarqueId: string) =>
  (await coleccionarPagosDeMision(testPrisma, embarqueId)).reduce((s, p) => s + p.monto, 0)

describe('#1224 fase 2 — cobro al cerrar el embarque: del fiado más antiguo al más nuevo, con quién lo recibió', () => {
  beforeAll(async () => {
    await resetAndSeed()
    userId = (await getAdminUser()).id
    authUser.id = userId
    trabajadorId = (await testPrisma.trabajador.create({ data: { nombre: 'Juan Cierre', rol: 'REPARTIDOR', usaMoto: true, userId } })).id
  })
  beforeEach(async () => {
    authUser.role = 'ADMIN'
    clienteId = (await testPrisma.cliente.create({
      data: { nombre: 'Pedro Cierre', telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`, direccion: 'Calle 3', activo: true },
    })).id
  })
  afterEach(() => { delete process.env[FLAG_ENTREGA_VIVA]; delete process.env.COBRO_RUTA_FIFO })
  afterAll(async () => { await disconnect() })

  it('#452: cierre rechaza titular cambiado tras obtener CARTERA, sin conciliar cobro ni entrega', async () => {
    const emb = await embarqueEnRuta(10)
    const hoy = await pedidoEnRuta(emb.id, 10)
    const otro = await testPrisma.cliente.create({ data: {
      nombre: 'Titular sintético alterno cierre', telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`, direccion: 'QA', activo: true,
    } })
    const fifo = await import('@/lib/cobro-entrega-fifo')
    const original = fifo.listarPedidosCobro
    const spy = vi.spyOn(fifo, 'listarPedidosCobro').mockImplementationOnce(async (tx, clientes) => {
      const ids = await original(tx, clientes)
      await testPrisma.$transaction([
        testPrisma.pedido.update({ where: { id: hoy.id }, data: { clienteId: otro.id } }),
        testPrisma.factura.updateMany({ where: { pedidoId: hoy.id }, data: { clienteId: otro.id } }),
      ])
      return ids
    })
    try {
      await expect(cerrar(emb.id, [{ pedidoId: hoy.id, cant: 10, pagos: [{ metodo: 'EFECTIVO', monto: 10_000 }] }])).rejects.toThrow(/^COBRO_CAMBIO_CONCURRENTE/)
      expect(await saldo(hoy.id)).toBe(10_000)
      expect(await cajaDelEmbarque(emb.id)).toBe(0)
      expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })).cPacaAguaEnt).toBe(0)
      expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).estado).toBe('EN_RUTA')
    } finally { spy.mockRestore() }
  })

  it('el cobro del cierre paga primero el fiado más antiguo; el pedido de hoy queda entregado y fiado', async () => {
    const viejo1 = await fiadoAnterior(10)
    const viejo2 = await fiadoAnterior(6)
    const emb = await embarqueEnRuta(10)
    const hoy = await pedidoEnRuta(emb.id, 10, { promesa: true })

    await cerrar(emb.id, [{ pedidoId: hoy.id, cant: 10, pagos: [{ metodo: 'EFECTIVO', monto: 10_000 }] }])

    expect(await saldo(viejo1)).toBe(0)
    expect(await saldo(viejo2)).toBe(6_000)
    expect(await saldo(hoy.id)).toBe(10_000)
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })).estadoEntrega).toBe('ENTREGADO')
    const [abono] = await pagosDe(viejo1)
    expect(Number(abono.monto)).toBe(10_000)
    expect(abono.embarqueId).toBe(emb.id)
    expect(abono.recibidoPorId).toBe(trabajadorId)
    expect(await pagosDe(hoy.id)).toEqual([])
    expect(await cajaDelEmbarque(emb.id)).toBe(10_000)
  })

  it('lo que sobra después de pagar todo queda como saldo a favor con embarque y repartidor, y la caja lo suma una vez', async () => {
    const viejo = await fiadoAnterior(10)
    const emb = await embarqueEnRuta(10)
    const hoy = await pedidoEnRuta(emb.id, 10)

    await cerrar(emb.id, [{ pedidoId: hoy.id, cant: 10, pagos: [{ metodo: 'EFECTIVO', monto: 23_000 }, { metodo: 'NEQUI', monto: 2_000 }] }])

    expect(await saldo(viejo)).toBe(0)
    expect(await saldo(hoy.id)).toBe(0)
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: clienteId } })).saldoFavor)).toBe(5_000)
    const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId } })
    expect(ingresos.reduce((s, i) => s + Number(i.monto), 0)).toBe(5_000)
    for (const i of ingresos) {
      expect(i.embarqueId).toBe(emb.id)
      expect(i.recibidoPorId).toBe(trabajadorId)
    }
    for (const p of [...(await pagosDe(viejo)), ...(await pagosDe(hoy.id))]) {
      expect(p.embarqueId).toBe(emb.id)
      expect(p.recibidoPorId).toBe(trabajadorId)
    }
    expect(await cajaDelEmbarque(emb.id)).toBe(25_000)
  })

  it('regresión: sin otras deudas el cobro va al pedido de hoy, como antes, y ahora dice quién lo recibió', async () => {
    const emb = await embarqueEnRuta(10)
    const hoy = await pedidoEnRuta(emb.id, 10)

    await cerrar(emb.id, [{ pedidoId: hoy.id, cant: 10, pagos: [{ metodo: 'EFECTIVO', monto: 10_000 }] }])

    expect(await saldo(hoy.id)).toBe(0)
    const [pago] = await pagosDe(hoy.id)
    expect(Number(pago.monto)).toBe(10_000)
    expect(pago.embarqueId).toBe(emb.id)
    expect(pago.recibidoPorId).toBe(trabajadorId)
    expect(await cajaDelEmbarque(emb.id)).toBe(10_000)
  })

  it('regresión: sin otras deudas, cobrar más de lo debido se sigue rechazando y nada cambia', async () => {
    const emb = await embarqueEnRuta(10)
    const hoy = await pedidoEnRuta(emb.id, 10)

    await expect(cerrar(emb.id, [{ pedidoId: hoy.id, cant: 10, pagos: [{ metodo: 'EFECTIVO', monto: 15_000 }] }])).rejects.toThrow()

    expect(await pagosDe(hoy.id)).toEqual([])
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: emb.id } })).estado).toBe('EN_RUTA')
  })

  it('con COBRO_RUTA_FIFO=false el cobro del cierre va al pedido de hoy como antes', async () => {
    const viejo = await fiadoAnterior(10)
    process.env.COBRO_RUTA_FIFO = 'false'
    const emb = await embarqueEnRuta(10)
    const hoy = await pedidoEnRuta(emb.id, 10)

    await cerrar(emb.id, [{ pedidoId: hoy.id, cant: 10, pagos: [{ metodo: 'EFECTIVO', monto: 10_000 }] }])

    expect(await saldo(hoy.id)).toBe(0)
    expect(await saldo(viejo)).toBe(10_000)
    const [pago] = await pagosDe(hoy.id)
    expect(pago.recibidoPorId).toBeNull()
  })

  it('lo cobrado en la hoja se lee bajo el pedido que se entregó (abono al fiado más antiguo) y no se cuenta dos veces', async () => {
    const viejo = await fiadoAnterior(10)
    const emb = await embarqueEnRuta(10)
    const hoy = await pedidoEnRuta(emb.id, 10)
    const r = await entregarEnHoja(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 12_000 }])
    expect(r.status).toBe(200)

    const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id }, select: { id: true, entregaOfflineId: true } })
    const recibido = await leerRecibidoMision(testPrisma, emb.id, [p])
    const deHoy = recibido.porPedido[hoy.id]
    expect(deHoy.total).toBe(12_000)
    expect(deHoy.efectivo).toBe(12_000)
    expect(deHoy.abonos).toEqual([expect.objectContaining({ pedidoId: viejo, monto: 10_000 })])
    expect(deHoy.alPedido).toBe(2_000)
    expect(recibido.porPedido[viejo]).toBeUndefined()
    expect(recibido.sinPedido.total).toBe(0)
    expect(recibido.porMetodo.EFECTIVO).toBe(12_000)
    expect(await cajaDelEmbarque(emb.id)).toBe(12_000)

    const { GET } = await import('@/app/api/embarques/[id]/cerrar/recibido/route')
    const res = await GET(req({}), { params: Promise.resolve({ id: emb.id }) })
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.data?.recibido?.porMetodo?.EFECTIVO ?? json.recibido?.porMetodo?.EFECTIVO).toBe(12_000)
  })
})
