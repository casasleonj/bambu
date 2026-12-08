// @tests #630 F4A — conteo único de unidades buenas y stock final físico opcional. Handlers y PostgreSQL reales; datos sintéticos.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST as crearProduccion } from '@/app/api/produccion/route'
import { PUT as editarProduccion } from '@/app/api/produccion/[id]/route'

let adminId: string
const json = { 'Content-Type': 'application/json' }
const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', { method: 'POST', headers: json, body: JSON.stringify(body) })
const put = (id: string, body: unknown) => new NextRequest(`http://localhost/api/produccion/${id}`, { method: 'PUT', headers: json, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

const sellador = () => testPrisma.trabajador.create({
  data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
})
const itemsDe = (id: string) => testPrisma.produccionItem.findMany({
  where: { produccionId: id }, orderBy: { producto: 'asc' },
})
const agua = async (id: string) => (await itemsDe(id)).find(i => i.producto === 'PACA_AGUA')!

async function limpiar() {
  await testPrisma.produccionItem.deleteMany({})
  await testPrisma.produccion.deleteMany({})
  await testPrisma.cierreDia.deleteMany({})
  await testPrisma.config.deleteMany({ where: { clave: { in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO', 'STOCK_INI_BOTELLON', 'STOCK_ESTIMADO_HOY'] } } })
}

describe('#630 F4A — conteo único y stock final físico opcional', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(disconnect)
  beforeEach(async () => {
    await limpiar()
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
  })

  const alta = async (items: unknown[], extra: Record<string, unknown> = {}) => {
    const s = await sellador()
    const res = await crearProduccion(post({ turno: 'MANANA', trabajadorId: s.id, items, ...extra }))
    return { res, s }
  }

  it('A · un solo conteo `producido`: queda en producido y en conteoA/conteoB, sin físico = NULL y sin diferencia', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }])
    expect(res.status).toBe(201)
    const id = (await res.json()).produccion.id as string
    const a = await agua(id)
    expect([a.producido, a.conteoA, a.conteoB]).toEqual([25, 25, 25])
    expect(a.stockFinFisico).toBeNull()
    expect(a.diferencia).toBe(0)
  })

  it('B · sin físico no se exige observación (no hay diferencia que justificar)', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }])
    expect(res.status).toBe(201) // sin obs
  })

  it('C · un 0 contado expresamente SÍ es un conteo: diferencia y observación requerida', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25, stockFinFisico: 0 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }])
    expect(res.status).toBe(400) // observación requerida: esperado 25, contado 0
    expect(JSON.stringify(await res.json())).toMatch(/observaciones/)
  })

  it('D · con observación y un 0 contado se guarda la diferencia real', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25, stockFinFisico: 0 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }], { obs: 'Se llevaron el stock' })
    expect(res.status).toBe(201)
    const a = await agua((await res.json()).produccion.id)
    expect([a.stockFinFisico, a.diferencia]).toEqual([0, 25])
  })

  it('E · un cliente anterior con conteoA/conteoB sigue funcionando', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', conteoA: 30, conteoB: 30, stockFinFisico: 30 }, { producto: 'PACA_HIELO', conteoA: 0, conteoB: 0, stockFinFisico: 0 }])
    expect(res.status).toBe(201)
    expect((await agua((await res.json()).produccion.id)).producido).toBe(30)
  })

  it('F · PUT con `producido` corrige el conteo y recalcula', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }])
    const id = (await res.json()).produccion.id as string
    const r2 = await editarProduccion(put(id, { items: [{ producto: 'PACA_AGUA', producido: 40 }, { producto: 'PACA_HIELO' }] }), ctx(id))
    expect(r2.status).toBe(200)
    const a = await agua(id)
    expect([a.producido, a.conteoA, a.conteoB, a.stockFinEsperado]).toEqual([40, 40, 40, 40])
  })

  it('G · PUT con stockFinFisico null devuelve el registro a «sin dato»', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25, stockFinFisico: 25 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }])
    const id = (await res.json()).produccion.id as string
    expect((await agua(id)).stockFinFisico).toBe(25)
    const r2 = await editarProduccion(put(id, { items: [{ producto: 'PACA_AGUA', stockFinFisico: null }, { producto: 'PACA_HIELO' }] }), ctx(id))
    expect(r2.status).toBe(200)
    const a = await agua(id)
    expect([a.stockFinFisico, a.diferencia]).toEqual([null, 0])
  })

  it('H · reintento con el mismo offlineId (sin físico) es idempotente: no duplica', async () => {
    const s = await sellador()
    const cuerpo = { turno: 'MANANA', trabajadorId: s.id, offlineId: randomUUID(), items: [{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }] }
    const r1 = await crearProduccion(post(cuerpo))
    const r2 = await crearProduccion(post(cuerpo))
    expect(r1.status).toBe(201)
    expect(r2.status).toBe(200)
    expect(await testPrisma.produccion.count({ where: { trabajadorId: s.id } })).toBe(1)
  })
})
