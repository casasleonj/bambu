// @tests #1224 — el repartidor entrega en ruta a un cliente que ya debía otros pedidos: el dinero paga primero el
// fiado más antiguo (como la oficina en #1203), cada abono queda con el embarque y con quién lo recibió, lo que
// sobra queda como saldo a favor con el mismo rastro, y la caja del embarque suma exactamente lo recibido.
// Handler REAL de `/api/pedidos/[id]/entrega`, Postgres real. Datos 100% sintéticos.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: () => {},
  revalidatePath: () => {},
}))

const authUser: { id: string; role: string } = { id: 'placeholder', role: 'REPARTIDOR' }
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

const FLAG_ENTREGA_VIVA = 'EMBARQUE_ENTREGA_VIVA_DESDE'
const PRECIO = 1_000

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

async function entregar(pedidoId: string, embarqueId: string, cant: number, pagos: Array<{ metodo: string; monto: number }>, extra: Record<string, unknown> = {}) {
  const { POST } = await import('@/app/api/pedidos/[id]/entrega/route')
  const body = {
    itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: cant }], pagos, embarqueId, embarqueEntregaId: embarqueId,
    offlineId: `ruta-${Math.random().toString(36).slice(2, 10)}`, ...extra,
  }
  const res = await POST(req(body), { params: Promise.resolve({ id: pedidoId }) })
  return { status: res.status, body: await res.json(), offlineId: body.offlineId }
}

/** Un fiado anterior: entregado en ruta sin dinero, con la deuda aceptada por la oficina. */
async function fiadoAnterior(cant: number) {
  const emb = await embarqueEnRuta()
  const p = await pedidoEnRuta(emb.id, cant, { promesa: true })
  const r = await entregar(p.id, emb.id, cant, [])
  expect(r.status).toBe(200)
  return p.id
}

const saldo = async (id: string) => Number((await testPrisma.pedido.findUniqueOrThrow({ where: { id } })).saldo)
const pagosDe = (id: string) => testPrisma.pago.findMany({ where: { pedidoId: id }, orderBy: { createdAt: 'asc' } })
const cajaDelEmbarque = async (embarqueId: string) =>
  (await coleccionarPagosDeMision(testPrisma, embarqueId)).reduce((s, p) => s + p.monto, 0)

describe('#1224 — cobro en ruta: del fiado más antiguo al más nuevo, sin perder quién recibió el dinero', () => {
  beforeAll(async () => {
    await resetAndSeed()
    userId = (await getAdminUser()).id
    authUser.id = userId
    trabajadorId = (await testPrisma.trabajador.create({ data: { nombre: 'Juan Ruta', rol: 'REPARTIDOR', usaMoto: true, userId } })).id
  })
  beforeEach(async () => {
    authUser.role = 'REPARTIDOR'
    process.env[FLAG_ENTREGA_VIVA] = '2000-01-01T00:00:00.000Z'
    clienteId = (await testPrisma.cliente.create({
      data: { nombre: 'Pedro Ruta', telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`, direccion: 'Calle 2', activo: true },
    })).id
  })
  afterEach(() => { delete process.env[FLAG_ENTREGA_VIVA]; delete process.env.COBRO_RUTA_FIFO })
  afterAll(async () => { await disconnect() })

  it('#452: el cobro FIFO bloquea los pedidos candidatos antes del candado de carga', async () => {
    const viejo = await fiadoAnterior(10)
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)
    const locks = await import('@/lib/locks')
    const spy = vi.spyOn(locks, 'acquireAdvisoryLockTx')
    try {
      const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 10_000 }])
      expect(r.status).toBe(200)
      const secuencia = spy.mock.calls.map(([, ns, id]) => `${ns}:${id}`)
      const cargo = secuencia.indexOf(`EMBARQUE_CARGA:${emb.id}`)
      const deuda = secuencia.indexOf(`PEDIDO:${viejo}`)
      expect(cargo).toBeGreaterThanOrEqual(0)
      expect(deuda).toBeGreaterThanOrEqual(0)
      expect(deuda).toBeLessThan(cargo)
      expect(secuencia.slice(cargo + 1).filter(k => k.startsWith('PEDIDO:'))).toEqual([])
      expect(await cajaDelEmbarque(emb.id)).toBe(10_000)
    } finally { spy.mockRestore() }
  })

  it('#452: una deuda nueva aparecida después de leer candidatos fuerza 409 y no cobra fuera del candado', async () => {
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)
    const fifo = await import('@/lib/cobro-entrega-fifo')
    const original = fifo.listarPedidosCobro
    let nuevoId = ''
    const spy = vi.spyOn(fifo, 'listarPedidosCobro').mockImplementationOnce(async (tx, clientes) => {
      const ids = await original(tx, clientes)
      // Simula un escritor legado que no respeta CARTERA. La base y todas las
      // lecturas de negocio son reales; el único punto inyectado es el orden.
      const nuevo = await testPrisma.pedido.create({ data: {
        clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: new Date(Date.now() - 86_400_000),
        total: 2_000, totalPagado: 0, saldo: 2_000, estadoEntrega: 'ENTREGADO',
        estado: 'ENTREGADO', estadoPago: 'PENDIENTE', entregadoAt: new Date(Date.now() - 86_400_000),
        items: { create: [{ producto: 'PACA_AGUA', cantPedido: 2, cantEntrega: 2, precio: PRECIO, subtotal: 2_000 }] },
      } })
      nuevoId = nuevo.id
      return ids
    })
    try {
      const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 10_000 }])
      expect(nuevoId).not.toBe('')
      expect(r.status, JSON.stringify(r.body)).toBe(409)
      expect(await saldo(nuevoId)).toBe(2_000)
      expect(await saldo(hoy.id)).toBe(10_000)
      expect(await pagosDe(nuevoId)).toEqual([])
      expect(await cajaDelEmbarque(emb.id)).toBe(0)
      expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })).cPacaAguaEnt).toBe(0)
    } finally { spy.mockRestore() }
  })

  it('#452: si cambia el titular al adquirir la cartera, no aplica el cobro con un reparto obsoleto', async () => {
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)
    const nuevoTitular = await testPrisma.cliente.create({ data: {
      nombre: 'Titular sintético alterno', telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`, direccion: 'QA', activo: true,
    } })
    const fifo = await import('@/lib/cobro-entrega-fifo')
    const original = fifo.listarPedidosCobro
    const spy = vi.spyOn(fifo, 'listarPedidosCobro').mockImplementationOnce(async (tx, clientes) => {
      const ids = await original(tx, clientes)
      // Cambio externo de titular mientras se espera el candado PEDIDO.
      await testPrisma.$transaction([
        testPrisma.pedido.update({ where: { id: hoy.id }, data: { clienteId: nuevoTitular.id } }),
        testPrisma.factura.updateMany({ where: { pedidoId: hoy.id }, data: { clienteId: nuevoTitular.id } }),
      ])
      return ids
    })
    try {
      const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 10_000 }])
      expect(r.status, JSON.stringify(r.body)).toBe(409)
      expect(await saldo(hoy.id)).toBe(10_000)
      expect(await cajaDelEmbarque(emb.id)).toBe(0)
      expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })).cPacaAguaEnt).toBe(0)
    } finally { spy.mockRestore() }
  })

  it('#429: entregar 5 de 10 y cobrar las 5 no exige fiado por las 5 pendientes', async () => {
    vi.stubEnv('FIADO_ENTREGA_PARCIAL', 'true')
    try {
      const emb = await embarqueEnRuta()
      const hoy = await pedidoEnRuta(emb.id, 10)
      const r = await entregar(hoy.id, emb.id, 5, [{ metodo: 'EFECTIVO', monto: 5_000 }])
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })
      expect(p).toMatchObject({ estadoEntrega: 'PENDIENTE', cPacaAguaEnt: 5, embarqueId: null })
      expect(Number(p.total)).toBe(10_000); expect(Number(p.saldo)).toBe(5_000)
      expect(await cajaDelEmbarque(emb.id)).toBe(5_000)
    } finally { vi.unstubAllEnvs() }
  })

  it('#429: entrega parcial pagada al precio real con deuda anterior no aumenta el exigible total', async () => {
    vi.stubEnv('FIADO_ENTREGA_PARCIAL', 'true')
    try {
      const viejo = await fiadoAnterior(10)
      const emb = await embarqueEnRuta()
      const hoy = await pedidoEnRuta(emb.id, 10)
      const r = await entregar(hoy.id, emb.id, 5, [{ metodo: 'EFECTIVO', monto: 5_000 }])
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      // Antes: exigibles 10.000 de viejo. Después: 5.000 viejo + 5.000 entregados hoy todavía sin pagar.
      // Las otras 5 pacas no son exigibles. Se mantiene el FIFO y no aumenta la deuda exigible.
      expect(await saldo(viejo)).toBe(5_000)
      const p = await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })
      expect(p).toMatchObject({ estadoEntrega: 'PENDIENTE', cPacaAguaEnt: 5, embarqueId: null })
      expect(Number(p.saldo)).toBe(10_000)
      expect(await cajaDelEmbarque(emb.id)).toBe(5_000)
    } finally { vi.unstubAllEnvs() }
  })

  it('#429: un anticipo de 2.000 reduce el nuevo exigible; el cobro de 3.000 conserva el total de deuda entre pedidos', async () => {
    vi.stubEnv('FIADO_ENTREGA_PARCIAL', 'true')
    try {
      const viejo = await fiadoAnterior(10)
      const emb = await embarqueEnRuta()
      const hoy = await pedidoEnRuta(emb.id, 10)
      // Estado inicial sintético de un pago recibido antes de salir: pedido,
      // pago e importe de factura coinciden. No pertenece a la caja del viaje.
      await testPrisma.$transaction([
        testPrisma.pedido.update({ where: { id: hoy.id }, data: { totalPagado: 2_000, saldo: 8_000, estadoPago: 'PARCIAL' } }),
        testPrisma.pago.create({ data: { pedidoId: hoy.id, metodo: 'EFECTIVO', monto: 2_000 } }),
        testPrisma.factura.updateMany({ where: { pedidoId: hoy.id }, data: { montoPagado: 2_000, saldo: 8_000 } }),
      ])
      const r = await entregar(hoy.id, emb.id, 5, [{ metodo: 'EFECTIVO', monto: 3_000 }])
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const actual = await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })
      expect(actual).toMatchObject({ cPacaAguaEnt: 5, estadoEntrega: 'PENDIENTE', embarqueId: null })
      expect(Number(actual.totalPagado)).toBe(2_000)
      expect(await saldo(viejo)).toBe(7_000)
      expect(await saldo(hoy.id)).toBe(8_000)
      expect(await saldo(viejo) + 5_000 - Number(actual.totalPagado)).toBe(10_000)
      expect(await cajaDelEmbarque(emb.id)).toBe(3_000)
      expect((await pagosDe(hoy.id)).map(p => Number(p.monto))).toEqual([2_000])
    } finally { vi.unstubAllEnvs() }
  })

  it('#429: segunda entrega del mismo pedido solo exige el nuevo incremento al mantener deuda anterior', async () => {
    vi.stubEnv('FIADO_ENTREGA_PARCIAL', 'true')
    try {
      const viejo = await fiadoAnterior(10)
      const primera = await embarqueEnRuta()
      const hoy = await pedidoEnRuta(primera.id, 10)
      expect((await entregar(hoy.id, primera.id, 3, [{ metodo: 'EFECTIVO', monto: 3_000 }])).status).toBe(200)
      expect(await saldo(viejo)).toBe(7_000)
      const segunda = await embarqueEnRuta()
      // Reasignación sintética de las 7 unidades pendientes al siguiente viaje.
      await testPrisma.pedido.update({ where: { id: hoy.id }, data: { embarqueId: segunda.id, estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA' } })
      const r = await entregar(hoy.id, segunda.id, 2, [{ metodo: 'EFECTIVO', monto: 2_000 }])
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const actual = await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })
      expect(actual).toMatchObject({ cPacaAguaEnt: 5, estadoEntrega: 'PENDIENTE', embarqueId: null })
      expect(Number(actual.totalPagado)).toBe(0)
      expect(await saldo(viejo)).toBe(5_000)
      expect(await saldo(hoy.id)).toBe(10_000)
      expect(await saldo(viejo) + 5_000 - Number(actual.totalPagado)).toBe(10_000)
      expect(await cajaDelEmbarque(primera.id)).toBe(3_000)
      expect(await cajaDelEmbarque(segunda.id)).toBe(2_000)
    } finally { vi.unstubAllEnvs() }
  })

  it('#429: entregar 5 de 10 cobrando 4.000 sí aumenta deuda, se revierte sin autorización', async () => {
    vi.stubEnv('FIADO_ENTREGA_PARCIAL', 'true')
    try {
      const viejo = await fiadoAnterior(10)
      const emb = await embarqueEnRuta()
      const hoy = await pedidoEnRuta(emb.id, 10)
      const r = await entregar(hoy.id, emb.id, 5, [{ metodo: 'EFECTIVO', monto: 4_000 }])
      expect(r.status).toBe(422)
      expect(await saldo(viejo)).toBe(10_000)
      expect(await cajaDelEmbarque(emb.id)).toBe(0)
      expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })).cPacaAguaEnt).toBe(0)
    } finally { vi.unstubAllEnvs() }
  })

  it('caso A: paga lo de hoy en dinero → va al fiado más antiguo, se entrega y el pedido de hoy queda fiado', async () => {
    const viejo1 = await fiadoAnterior(10)
    const viejo2 = await fiadoAnterior(6)
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)

    const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 10_000 }])
    expect(r.status).toBe(200)
    expect(await saldo(viejo1)).toBe(0)
    expect(await saldo(viejo2)).toBe(6_000)
    expect(await saldo(hoy.id)).toBe(10_000)
    const h = await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })
    expect(h.estadoEntrega).toBe('ENTREGADO')
    expect(h.estadoPago).toBe('PENDIENTE')

    // No se pierde la pista: el abono dice qué embarque lo cobró y qué repartidor recibió el dinero.
    const [abono] = await pagosDe(viejo1)
    expect(Number(abono.monto)).toBe(10_000)
    expect(abono.embarqueId).toBe(emb.id)
    expect(abono.recibidoPorId).toBe(trabajadorId)
    expect(await pagosDe(hoy.id)).toEqual([])
    // La caja del embarque de hoy cuenta el dinero que Juan recibió, aunque pagó otro pedido.
    expect(await cajaDelEmbarque(emb.id)).toBe(10_000)
  })

  it('caso B: paga menos que lo de hoy y sin deuda aceptada → no se entrega y no queda ningún abono', async () => {
    const viejo = await fiadoAnterior(10)
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)

    const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 5_000 }])
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(JSON.stringify(r.body)).toContain('FIADO_NO_AUTORIZADO')
    expect(await saldo(viejo)).toBe(10_000)
    expect(await testPrisma.pago.count({ where: { pedido: { clienteId } } })).toBe(0)
    expect((await testPrisma.pedido.findUniqueOrThrow({ where: { id: hoy.id } })).estadoEntrega).toBe('EN_RUTA')
    expect(await cajaDelEmbarque(emb.id)).toBe(0)
  })

  it('caso B con la deuda aceptada por la oficina → se entrega y los $5.000 van al fiado más antiguo', async () => {
    const viejo = await fiadoAnterior(10)
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10, { promesa: true })

    const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 5_000 }])
    expect(r.status).toBe(200)
    expect(await saldo(viejo)).toBe(5_000)
    expect(await saldo(hoy.id)).toBe(10_000)
    expect(await cajaDelEmbarque(emb.id)).toBe(5_000)
  })

  it('lo que sobra después de pagar todo queda como saldo a favor con embarque y repartidor, y la caja lo suma una vez', async () => {
    const viejo = await fiadoAnterior(10)
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)

    const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 23_000 }, { metodo: 'NEQUI', monto: 2_000 }])
    expect(r.status).toBe(200)
    expect(await saldo(viejo)).toBe(0)
    expect(await saldo(hoy.id)).toBe(0)
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: clienteId } })).saldoFavor)).toBe(5_000)
    const ingresos = await testPrisma.ingresoSaldoFavor.findMany({ where: { clienteId } })
    expect(ingresos.reduce((s, i) => s + Number(i.monto), 0)).toBe(5_000)
    for (const i of ingresos) {
      expect(i.embarqueId).toBe(emb.id)
      expect(i.recibidoPorId).toBe(trabajadorId)
    }
    expect(await cajaDelEmbarque(emb.id)).toBe(25_000)
  })

  it('reintento con la misma clave (sin señal): no duplica abonos ni saldo a favor', async () => {
    await fiadoAnterior(10)
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)
    const pagos = [{ metodo: 'EFECTIVO', monto: 22_000 }]
    const primero = await entregar(hoy.id, emb.id, 10, pagos)
    expect(primero.status).toBe(200)
    const segundo = await entregar(hoy.id, emb.id, 10, pagos, { offlineId: primero.offlineId })
    expect(segundo.status).toBe(200)
    expect(segundo.body.deduped).toBe(true)
    expect(await testPrisma.pago.count({ where: { pedido: { clienteId } } })).toBe(2)
    expect(Number((await testPrisma.cliente.findUniqueOrThrow({ where: { id: clienteId } })).saldoFavor)).toBe(2_000)
    expect(await cajaDelEmbarque(emb.id)).toBe(22_000)
  })

  it('regresión: sin otras deudas el cobro va al pedido de hoy, como antes, y ahora dice quién lo recibió', async () => {
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)
    const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 10_000 }])
    expect(r.status).toBe(200)
    const [pago] = await pagosDe(hoy.id)
    expect(Number(pago.monto)).toBe(10_000)
    expect(pago.embarqueId).toBe(emb.id)
    expect(pago.recibidoPorId).toBe(trabajadorId)
    expect(await cajaDelEmbarque(emb.id)).toBe(10_000)
  })

  it('regresión: sin otras deudas, cobrar más de lo debido se sigue rechazando', async () => {
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)
    const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 15_000 }])
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(await pagosDe(hoy.id)).toEqual([])
  })

  it('la hoja lee lo que debía el cliente partido alrededor del pedido de hoy (y nada con los precios ocultos)', async () => {
    const viejo = await fiadoAnterior(10)
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)
    const { GET } = await import('@/app/api/pedidos/[id]/entrega/deudas/route')
    const leer = async () => (await GET(req({}), { params: Promise.resolve({ id: hoy.id }) })).json()
    const r = await leer()
    expect(r.success).toBe(true)
    expect(r.deudas.anteriores.map((d: { id: string }) => d.id)).toEqual([viejo])
    expect(r.deudas.posteriores).toEqual([])
    await testPrisma.config.upsert({ where: { clave: 'BLOQUEAR_PRECIOS_REPARTIDOR' }, create: { clave: 'BLOQUEAR_PRECIOS_REPARTIDOR', valor: 'true' }, update: { valor: 'true' } })
    try {
      expect((await leer()).deudas).toBeNull()
    } finally {
      await testPrisma.config.update({ where: { clave: 'BLOQUEAR_PRECIOS_REPARTIDOR' }, data: { valor: 'false' } })
    }
  })

  it('con COBRO_RUTA_FIFO=false el dinero va al pedido de hoy como antes', async () => {
    process.env.COBRO_RUTA_FIFO = 'false'
    const viejo = await fiadoAnterior(10)
    const emb = await embarqueEnRuta()
    const hoy = await pedidoEnRuta(emb.id, 10)
    const r = await entregar(hoy.id, emb.id, 10, [{ metodo: 'EFECTIVO', monto: 10_000 }])
    expect(r.status).toBe(200)
    expect(await saldo(hoy.id)).toBe(0)
    expect(await saldo(viejo)).toBe(10_000)
  })
})
