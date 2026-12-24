// @tests #433 — "Nuevo Embarque": crear el embarque y asignar los pedidos elegidos
// (Postgres real, handlers reales de POST /api/embarques y PUT /api/embarques/[id]).
//
// El wizard crea con POST (guarda `Embarque.offlineId`) y asigna con PUT. Si el PUT
// reenvía ese mismo `offlineId`, el servidor lo toma por un reintento y responde
// `deduped: true` SIN asignar: el embarque queda vacío y la pantalla dice "éxito".
// La asignación no lleva `offlineId`; y debe ser idempotente.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST } from '@/app/api/embarques/route'
import { PUT } from '@/app/api/embarques/[id]/route'
import { crearPedidoUseCase } from '@/modules/pedidos'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

describe('#433 — crear embarque y asignar pedidos (wizard "Nuevo Embarque")', () => {
  let adminId: string
  let seq = 0

  /** Un trabajador por embarque: no puede tener dos abiertos a la vez. */
  async function crearEmbarque(offlineId: string) {
    seq += 1
    const trabajadorId = (await testPrisma.trabajador.create({
      data: { nombre: `Rep Asignar ${seq}`, rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500 },
    })).id
    const req = new NextRequest('http://localhost/api/embarques', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trabajadorId, horaSalida: '08:00', carga: [{ producto: 'PACA_AGUA', cargadas: 5 }], offlineId }),
    })
    const res = await POST(req)
    const body = (await res.json()) as Json
    return { status: res.status, id: body.embarque?.id as string }
  }

  async function asignar(embarqueId: string, body: Record<string, unknown>) {
    const req = new NextRequest(`http://localhost/api/embarques/${embarqueId}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const res = await PUT(req, { params: Promise.resolve({ id: embarqueId }) })
    return { status: res.status, body: (await res.json()) as Json }
  }

  async function pedidoNuevo() {
    seq += 1
    const clienteId = (await testPrisma.cliente.create({
      data: { nombre: `Cliente Asignar ${seq}`, telefono: `31${String(Date.now()).slice(-6)}${String(seq).padStart(2, '0')}`, direccion: 'Calle 1 # 2-3', barrio: 'Centro', activo: true },
    })).id
    const { pedido } = await crearPedidoUseCase.execute({
      clienteId, canal: 'DOMICILIO', origen: 'PEDIDO',
      items: [{ producto: 'PACA_AGUA', cantidad: 5 }] as never,
      pagos: [], createdById: adminId, createdByRole: 'ADMIN',
      offlineId: `asig-${Date.now()}-${seq}`,
    })
    return pedido.id
  }

  const embarqueDe = async (pedidoId: string) =>
    (await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedidoId }, select: { embarqueId: true } })).embarqueId

  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(() => { mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' }) })

  it('PUT con el MISMO offlineId del POST es un reintento: no asigna (por eso el wizard no debe enviarlo)', async () => {
    const offlineId = `wiz-${Date.now()}-a`
    const e = await crearEmbarque(offlineId)
    expect(e.status).toBe(201)
    const pedidoId = await pedidoNuevo()

    const r = await asignar(e.id, { pedidoIds: [pedidoId], offlineId })
    expect(r.status).toBe(200)
    expect(r.body.deduped).toBe(true)
    expect(await embarqueDe(pedidoId)).toBeNull()
  })

  it('PUT de asignación SIN offlineId asigna el pedido al embarque creado con offlineId', async () => {
    const e = await crearEmbarque(`wiz-${Date.now()}-b`)
    const pedidoId = await pedidoNuevo()

    const r = await asignar(e.id, { pedidoIds: [pedidoId] })
    expect(r.status).toBe(200)
    expect(await embarqueDe(pedidoId)).toBe(e.id)
    const pedido = await testPrisma.pedido.findUniqueOrThrow({ where: { id: pedidoId } })
    expect(pedido.estadoEntrega).toBe('EN_RUTA')
  })

  it('repetir la misma asignación es idempotente (200), no un 409 con lista vacía', async () => {
    const e = await crearEmbarque(`wiz-${Date.now()}-c`)
    const pedidoId = await pedidoNuevo()

    expect((await asignar(e.id, { pedidoIds: [pedidoId] })).status).toBe(200)
    const otraVez = await asignar(e.id, { pedidoIds: [pedidoId] })
    expect(otraVez.status).toBe(200)
    expect(await embarqueDe(pedidoId)).toBe(e.id)
  })

  it('un pedido que ya está en OTRO embarque sigue dando 409 y no se pisa', async () => {
    const dueno = await crearEmbarque(`wiz-${Date.now()}-d1`)
    const otro = await crearEmbarque(`wiz-${Date.now()}-d2`)
    const pedidoId = await pedidoNuevo()
    expect((await asignar(dueno.id, { pedidoIds: [pedidoId] })).status).toBe(200)

    const r = await asignar(otro.id, { pedidoIds: [pedidoId] })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain(pedidoId)
    expect(await embarqueDe(pedidoId)).toBe(dueno.id)
  })

  it('mezcla: los libres se asignan y los de otro embarque se reportan (409), sin pisar', async () => {
    const dueno = await crearEmbarque(`wiz-${Date.now()}-e1`)
    const nuevo = await crearEmbarque(`wiz-${Date.now()}-e2`)
    const ajeno = await pedidoNuevo()
    const libre = await pedidoNuevo()
    await asignar(dueno.id, { pedidoIds: [ajeno] })

    const r = await asignar(nuevo.id, { pedidoIds: [ajeno, libre] })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain(ajeno)
    expect(await embarqueDe(ajeno)).toBe(dueno.id)
  })
  it.each([3, 7])('#630: la carga editada conserva autoridad física y bodega (%i)', async unidades => {
    const desde = new Date()
    const e = await crearEmbarque(`qa630-editar-${unidades}-${Date.now()}`)
    expect(e.status).toBe(201)
    const r = await asignar(e.id, { carga: [{ producto: 'PACA_AGUA', cargadas: unidades }] })
    expect(r.status).toBe(200)
    const { calcularDisponibilidadFisicaPrisma } = await import('@/modules/embarques/domain/services/disponibilidad-fisica.service')
    const { movimientoFabrica } = await import('@/lib/salidas-fabrica')
    expect((await calcularDisponibilidadFisicaPrisma(testPrisma, e.id)).custodia.PACA_AGUA).toBe(unidades)
    const m = await movimientoFabrica(testPrisma, { desde, hasta: new Date(Date.now()+1) })
    expect(m.salidas.PACA_AGUA-m.entradas.PACA_AGUA).toBe(unidades)
  })

  it('#630: quitar agua de una carga sin eliminar hielo no crea incertidumbre falsa', async () => {
    const desde = new Date()
    const e = await crearEmbarque(`qa630-cero-${Date.now()}`)
    expect(e.status).toBe(201)
    expect((await asignar(e.id, { carga: [{ producto: 'PACA_AGUA', cargadas: 5 }, { producto: 'PACA_HIELO', cargadas: 3 }] })).status).toBe(200)
    expect((await asignar(e.id, { carga: [{ producto: 'PACA_HIELO', cargadas: 3 }] })).status).toBe(200)
    const { movimientoFabrica } = await import('@/lib/salidas-fabrica')
    const { leerCustodiaBodega } = await import('@/lib/produccion-bodega')
    const m = await movimientoFabrica(testPrisma, { desde, hasta: new Date(Date.now()+1) })
    expect(m.salidas.PACA_AGUA - m.entradas.PACA_AGUA).toBe(0)
    expect(m.salidas.PACA_HIELO - m.entradas.PACA_HIELO).toBe(3)
    expect(m.inciertos ?? []).not.toContain('PACA_AGUA')
    expect((await leerCustodiaBodega(testPrisma)).agua.cargadasSinSalir).not.toBeNull()
  })

  it('#630/#452: una entrega parcial soltada no vuelve a descontar de bodega lo ya cargado', async () => {
    const desde = new Date()
    const e = await crearEmbarque(`qa452-bodega-parcial-${Date.now()}`)
    const p = await pedidoNuevo()
    expect((await asignar(e.id, { pedidoIds: [p] })).status).toBe(200)
    await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'EN_RUTA' } })
    const { entregarPedidoUseCase } = await import('@/modules/pedidos')
    await entregarPedidoUseCase.execute({ pedidoId: p, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 3 }], pagos: [], actorId: adminId })
    const pedido = await testPrisma.pedido.findUniqueOrThrow({ where: { id: p } })
    expect(pedido).toMatchObject({ embarqueId: null, estadoEntrega: 'PENDIENTE', cPacaAguaEnt: 3 })
    const { movimientoFabrica } = await import('@/lib/salidas-fabrica')
    const movimientos = await movimientoFabrica(testPrisma, { desde, hasta: new Date(Date.now() + 1) })
    expect(movimientos.salidas.PACA_AGUA).toBe(5)
    // Después el cliente recoge en fábrica el saldo pendiente. El primer
    // delta ya salió con el vehículo; las 2 siguientes sí salen de bodega.
    const b = await crearEmbarque(`qa452-bodega-pickup-${Date.now()}`)
    expect((await asignar(b.id, { pedidoIds: [p] })).status).toBe(200)
    await entregarPedidoUseCase.execute({ pedidoId: p, clienteRetiro: true, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: 2 }], pagos: [], actorId: adminId })
    const despues = await movimientoFabrica(testPrisma, { desde, hasta: new Date(Date.now() + 1) })
    expect(despues.salidas.PACA_AGUA).toBe(12) // 5 + 5 cargadas + 2 retiro directo
  })


})
