// @tests #865 F3 — ruta POST /api/pedidos/[id]/trasladar-fiado. PostgreSQL real; datos sintéticos.
// Con la activación cerrada la ruta responde 503 y NO cambia dinero ni crea deuda ni traslado.
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))

import { POST } from '@/app/api/pedidos/[id]/trasladar-fiado/route'

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const peticion = (cuerpo: unknown) => new NextRequest('http://localhost/api/pedidos/x/trasladar-fiado', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo) })
const como = (u: { id: string; role: string }) => { auth.user.id = u.id; auth.user.role = u.role }

describe('#865 F3 · ruta de traslado de fiado (activación cerrada)', () => {
  let admin: { id: string; role: string }, repartidor: { id: string; role: string }, clienteId: string, workerId: string

  async function pedido() {
    return db.pedido.create({
      data: { clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total: 10_000, totalPagado: 0, saldo: 10_000,
        estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', estadoPago: 'PENDIENTE',
        items: { create: [{ producto: 'PACA_AGUA', cantPedido: 4, cantEntrega: 4, precio: 2500, subtotal: 10_000 }] } },
    })
  }
  const cuerpoValido = (version: string) => ({ workerId, category: 'NO_COBRO_REPARTIDOR', key: `k-${Math.random().toString(36).slice(2)}`, version })

  beforeAll(async () => {
    await resetAndSeed()
    const a = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
    admin = { id: a.id, role: 'ADMIN' }
    repartidor = { id: a.id, role: 'REPARTIDOR' }
    clienteId = (await db.cliente.findFirstOrThrow()).id
    workerId = (await db.trabajador.findFirstOrThrow({ where: { activo: true } })).id
  }, 60_000)
  afterAll(async () => { await disconnect() })

  it('un rol sin permiso recibe 403 y no se crea nada', async () => {
    como(repartidor)
    const p = await pedido()
    const res = await POST(peticion(cuerpoValido(p.updatedAt.toISOString())), ctx(p.id))
    expect(res.status).toBe(403)
    expect(await db.responsibilityCase.count({ where: { pedidoId: p.id } })).toBe(0)
  })

  it('un cuerpo inválido o con campos de más recibe 400', async () => {
    como(admin)
    const p = await pedido()
    expect((await POST(peticion('no es json'), ctx(p.id))).status).toBe(400)
    expect((await POST(peticion({ workerId }), ctx(p.id))).status).toBe(400)
    expect((await POST(peticion({ ...cuerpoValido('v'), actorId: 'otro' }), ctx(p.id))).status).toBe(400)
  })

  it('con la activación cerrada, ni un pedido inexistente revela nada: 503 igual', async () => {
    como(admin)
    expect((await POST(peticion(cuerpoValido('v')), ctx('no-existe'))).status).toBe(503)
  })

  it('ADMIN con datos válidos: 503 TRASLADO_NO_ACTIVADO y el dinero no cambia, sin deuda ni traslado', async () => {
    como(admin)
    const p = await pedido()
    const res = await POST(peticion(cuerpoValido(p.updatedAt.toISOString())), ctx(p.id))
    expect(res.status).toBe(503)
    expect((await res.json()).error.code).toBe('TRASLADO_NO_ACTIVADO')
    const despues = await db.pedido.findUniqueOrThrow({ where: { id: p.id } })
    expect(Number(despues.saldo)).toBe(10_000)
    expect(Number(despues.totalTrasladado)).toBe(0)
    expect(await db.fiadoTraslado.count({ where: { pedidoId: p.id } })).toBe(0)
    expect(await db.responsibilityCase.count({ where: { pedidoId: p.id } })).toBe(0)
    expect(await db.deudaTrabajador.count({ where: { pedidoId: p.id } })).toBe(0)
  })
})
