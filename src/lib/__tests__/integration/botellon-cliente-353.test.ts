// @tests #353 — el botellón del cliente viaja con su pedido: la recogida (vacío) se registra sobre el pedido de
// botellón del embarque, la devolución (lleno) es la entrega de ese mismo pedido y no existe entrega suelta.
// Así un hecho físico es una sola salida, también con la entrega viva. Handlers y PostgreSQL reales; datos sintéticos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn(), revalidatePath: vi.fn() }))
const authUser: { id: string; role: string } = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: authUser })),
  requireRole: vi.fn(async (roles: string[]) => roles.includes(authUser.role) ? { user: authUser } : new Response(null, { status: 403 })),
  requireOwnership: vi.fn(async () => true),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => ({})) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser, getRepartidorUser, createTestCliente } from './setup'
import { POST as botellones, GET as recogidasDelEmbarque } from '@/app/api/embarques/[id]/botellones/route'
import { GET as enPlanta } from '@/app/api/botellones/en-planta/route'
import { calcularDisponibilidadFisicaPrisma } from '@/modules/embarques/domain/services/disponibilidad-fisica.service'

let clienteId: string
let clienteNombre: string
let adminId: string

async function embarque(estado: 'ABIERTO' | 'EN_RUTA' | 'CERRADO' = 'EN_RUTA') {
  const t = await testPrisma.trabajador.create({ data: { nombre: `Rep 353 ${randomUUID().slice(0, 6)}`, rol: 'REPARTIDOR', usaMoto: true } })
  return testPrisma.embarque.create({ data: { trabajadorId: t.id, estado, baseDinero: 0 } })
}

/** Pedido de botellón a domicilio (recogida + devolución del mismo envase), sin pagar. */
async function pedidoBotellon(embarqueId: string | null, cant = 1, estadoEntrega: 'PENDIENTE' | 'EN_RUTA' | 'ENTREGADO' = 'EN_RUTA', recogerBotellon = true) {
  const total = 7_500 * cant
  const entregado = estadoEntrega === 'ENTREGADO'
  return testPrisma.pedido.create({ data: {
    clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total, totalPagado: 0, saldo: total,
    estadoEntrega, estado: estadoEntrega, estadoPago: 'PENDIENTE', embarqueId, recogerBotellon,
    cBotellonDomPed: cant, cBotellonDomEnt: entregado ? cant : 0, precioBotellonDom: 7_500,
    items: { create: [{ producto: 'BOTELLON', cantPedido: cant, cantEntrega: entregado ? cant : 0, precio: 7_500, subtotal: total }] },
  } })
}

async function post(embarqueId: string, body: Record<string, unknown>) {
  const res = await botellones(new NextRequest(`http://localhost/api/embarques/${embarqueId}/botellones`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: embarqueId }) })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const botellonesDe = (embarqueId: string) =>
  testPrisma.embarqueMovimiento.findMany({ where: { embarqueId, producto: 'BOTELLON' } })

describe('#353 — botellón del cliente: recogida por pedido, sin entrega suelta', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id; authUser.id = adminId
    const c = await createTestCliente(`b353-${randomUUID().slice(0, 8)}`)
    clienteId = c.id
    clienteNombre = c.nombre
  })
  afterAll(disconnect)
  beforeEach(() => { authUser.role = 'ADMIN'; authUser.id = adminId })

  it('la entrega suelta de botellones se rechaza y no escribe nada', async () => {
    const e = await embarque()
    const r = await post(e.id, { accion: 'ENTREGA', cantidad: 2, offlineId: unico() })
    expect(r.status).toBe(409)
    expect((r.body.error as { code?: string }).code).toBe('ENTREGA_BOTELLON_POR_PEDIDO')
    expect(await botellonesDe(e.id)).toHaveLength(0)
  })

  it('una recogida sin pedido se rechaza', async () => {
    const e = await embarque()
    const r = await post(e.id, { accion: 'RECOGIDA', cantidad: 1, offlineId: unico() })
    expect(r.status).toBe(400)
    expect(await botellonesDe(e.id)).toHaveLength(0)
  })

  it('la recogida queda sobre el pedido y su cliente; una segunda del mismo pedido se rechaza', async () => {
    const e = await embarque()
    const p = await pedidoBotellon(e.id, 2)
    const r1 = await post(e.id, { accion: 'RECOGIDA', cantidad: 2, pedidoId: p.id, offlineId: unico() })
    expect(r1.status).toBe(201)
    const movs = await botellonesDe(e.id)
    expect(movs).toHaveLength(1)
    expect(movs[0]).toMatchObject({ tipo: 'RETORNO', cantidad: 2 })
    expect(movs[0].metadata).toMatchObject({ tipoEnvase: 'RECOGIDO', pedidoId: p.id, clienteId })

    const r2 = await post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: p.id, offlineId: unico() })
    expect(r2.status).toBe(409)
    expect((r2.body.error as { code?: string }).code).toBe('RECOGIDA_YA_REGISTRADA')
    expect(await botellonesDe(e.id)).toHaveLength(1)
  })

  it('solo se recoge el botellón de un pedido con recogida; el que ya está en la planta solo se entrega', async () => {
    const e = await embarque()
    const sinRecogida = await pedidoBotellon(e.id, 1, 'EN_RUTA', false)
    const r = await post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: sinRecogida.id, offlineId: unico() })
    expect(r.status).toBe(409)
    expect((r.body.error as { code?: string }).code).toBe('PEDIDO_SIN_RECOGIDA')
    expect(await botellonesDe(e.id)).toHaveLength(0)
  })

  it('reintento con el mismo offlineId no duplica', async () => {
    const e = await embarque()
    const p = await pedidoBotellon(e.id)
    const offlineId = unico()
    expect((await post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: p.id, offlineId })).status).toBe(201)
    const r2 = await post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: p.id, offlineId })
    expect(r2.status).toBe(200)
    expect(r2.body.deduped).toBe(true)
    expect(await botellonesDe(e.id)).toHaveLength(1)
  })

  it('rechaza recoger más botellones que los del pedido, un pedido de otro embarque o uno sin botellón', async () => {
    const e = await embarque()
    const otro = await embarque()
    const p = await pedidoBotellon(e.id, 1)
    const ajeno = await pedidoBotellon(otro.id, 1)
    const sinBotellon = await testPrisma.pedido.create({ data: {
      clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total: 1000, totalPagado: 0, saldo: 1000,
      estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'PENDIENTE', embarqueId: e.id, cPacaAguaPed: 1,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 0, precio: 1000, subtotal: 1000 }] },
    } })
    expect((await post(e.id, { accion: 'RECOGIDA', cantidad: 2, pedidoId: p.id, offlineId: unico() })).status).toBe(400)
    expect((await post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: ajeno.id, offlineId: unico() })).status).toBe(409)
    expect((await post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: sinBotellon.id, offlineId: unico() })).status).toBe(409)
    expect(await botellonesDe(e.id)).toHaveLength(0)
  })

  it('no registra recogidas en un embarque cerrado ni sobre un pedido ya entregado', async () => {
    const cerrado = await embarque('CERRADO')
    const p1 = await pedidoBotellon(cerrado.id)
    expect((await post(cerrado.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: p1.id, offlineId: unico() })).status).toBe(409)
    const e = await embarque()
    const p2 = await pedidoBotellon(e.id, 1, 'ENTREGADO')
    expect((await post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: p2.id, offlineId: unico() })).status).toBe(409)
  })

  it('dos recogidas a la vez del mismo pedido dejan una sola', async () => {
    const e = await embarque()
    const p = await pedidoBotellon(e.id)
    const rs = await Promise.all([
      post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: p.id, offlineId: unico() }),
      post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: p.id, offlineId: unico() }),
    ])
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409])
    expect(await botellonesDe(e.id)).toHaveLength(1)
  })

  it('el repartidor ve qué pedidos de su embarque ya tienen el botellón recogido, aunque sea de un embarque anterior', async () => {
    const anterior = await embarque()
    const actual = await embarque()
    const yaRecogido = await pedidoBotellon(anterior.id, 1)
    expect((await post(anterior.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: yaRecogido.id, offlineId: unico() })).status).toBe(201)
    // Lleno en la planta, la oficina lo pasa al embarque que lo devuelve.
    await testPrisma.pedido.update({ where: { id: yaRecogido.id }, data: { embarqueId: actual.id } })
    const porRecoger = await pedidoBotellon(actual.id, 1)
    const recogidoAqui = await pedidoBotellon(actual.id, 2)
    expect((await post(actual.id, { accion: 'RECOGIDA', cantidad: 2, pedidoId: recogidoAqui.id, offlineId: unico() })).status).toBe(201)

    const driver = await getRepartidorUser()
    const worker = await testPrisma.trabajador.findUniqueOrThrow({where:{userId:driver.id}})
    await testPrisma.embarque.update({where:{id:actual.id},data:{trabajadorId:worker.id}})
    authUser.id = driver.id; authUser.role = 'REPARTIDOR'
    const res = await recogidasDelEmbarque(new NextRequest(`http://localhost/api/embarques/${actual.id}/botellones`),
      { params: Promise.resolve({ id: actual.id }) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { recogidas: Array<{ pedidoId: string; cantidad: number; recogidoAt: string; enEsteEmbarque: boolean }> }
    const porPedido = new Map(body.recogidas.map((r) => [r.pedidoId, r]))
    expect(porPedido.get(yaRecogido.id)).toMatchObject({ cantidad: 1, enEsteEmbarque: false })
    expect(porPedido.get(recogidoAqui.id)).toMatchObject({ cantidad: 2, enEsteEmbarque: true })
    expect(porPedido.has(porRecoger.id)).toBe(false)
    expect(typeof porPedido.get(recogidoAqui.id)?.recogidoAt).toBe('string')
  })

  it('«en la planta» lista el botellón con su cliente y pedido hasta que el pedido se entrega', async () => {
    const e = await embarque()
    const p = await pedidoBotellon(e.id, 2)
    expect((await post(e.id, { accion: 'RECOGIDA', cantidad: 2, pedidoId: p.id, offlineId: unico() })).status).toBe(201)

    const leer = async () => {
      const res = await enPlanta()
      expect(res.status).toBe(200)
      return ((await res.json()) as { botellones: Array<{ pedidoId: string; numero: number; cliente: string; cantidad: number }> }).botellones
    }
    const fila = (await leer()).find((b) => b.pedidoId === p.id)
    expect(fila).toMatchObject({ numero: p.numero, cantidad: 2 })
    expect(fila?.cliente).toContain(clienteNombre)

    await testPrisma.pedido.update({ where: { id: p.id }, data: {
      estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', cBotellonDomEnt: 2,
    } })
    expect((await leer()).find((b) => b.pedidoId === p.id)).toBeUndefined()
  })

  it('«en la planta» solo es para la oficina', async () => {
    authUser.role = 'REPARTIDOR'
    const res = await enPlanta()
    expect(res.status).toBe(403)
  })

  it('sin entrega viva, el botellón entregado de un pedido baja lo que queda a bordo (ya no hay entrega suelta que lo cuente)', async () => {
    const e = await embarque()
    await testPrisma.embarqueCarga.create({ data: { embarqueId: e.id, productos: { create: [{ producto: 'BOTELLON', cantidad: 5 }] } } })
    const p = await pedidoBotellon(e.id, 2, 'ENTREGADO')
    const d = await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)
    expect(d.modo).toBe('ANTERIOR')
    expect(d.salidas.pedidos.BOTELLON).toBe(2)
    expect(d.custodia.BOTELLON).toBe(3)
    expect(p.id).toBeTruthy()
  })

  it('un pedido cuyo botellón se recogió vacío en este embarque no se promete desde este camión', async () => {
    const e = await embarque()
    await testPrisma.embarqueCarga.create({ data: { embarqueId: e.id, productos: { create: [{ producto: 'BOTELLON', cantidad: 3 }] } } })
    const recogido = await pedidoBotellon(e.id, 1)
    await pedidoBotellon(e.id, 1)
    expect((await post(e.id, { accion: 'RECOGIDA', cantidad: 1, pedidoId: recogido.id, offlineId: unico() })).status).toBe(201)
    const d = await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)
    expect(d.comprometido.BOTELLON).toBe(1)
    expect(d.custodia.BOTELLON).toBe(3)
  })
})

function unico() {
  return `b353-${randomUUID()}`
}
