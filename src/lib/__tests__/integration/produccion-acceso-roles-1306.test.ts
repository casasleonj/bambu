// @tests #1306 y observación 5 de la QA del PR #1316 (#1029) — quién usa Producción.
// Decisiones del PO (22 y 23-dic): la asistente usa Producción (ve y registra; corregir sigue siendo del admin);
// el sellador solo LEE su propio historial: no registra, no corrige y no ve el de otro sellador ni el stock del día.
// Handlers y PostgreSQL reales; datos sintéticos.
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
import { GET as listar, POST as crear } from '@/app/api/produccion/route'
import { PUT as editar } from '@/app/api/produccion/[id]/route'
import { GET as preview } from '@/app/api/produccion/preview/route'
import { GET as equipos } from '@/app/api/produccion/equipos/route'

const json = { 'Content-Type': 'application/json' }
const req = (url: string, init?: { method: string; body: unknown }) =>
  new NextRequest(`http://localhost${url}`, init ? { method: init.method, headers: json, body: JSON.stringify(init.body) } : undefined)
const como = (id: string, rol: string) =>
  mockAuth.mockResolvedValue({ user: { id, role: rol, rol, email: `${rol.toLowerCase()}@prueba.test` }, expires: '2099-01-01T00:00:00.000Z' })

let adminId: string
async function usuario(rol: 'ASISTENTE' | 'SELLADOR') {
  return testPrisma.user.create({ data: { username: `u-${randomUUID()}`, password: 'x', nombre: `Usuario ${rol}`, rol } })
}
async function sellador(userId?: string) {
  return testPrisma.trabajador.create({
    data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330, ...(userId ? { userId } : {}) },
  })
}
const cuerpo = (trabajadorId: string, turno = 'MANANA') => ({
  turno, trabajadorId, obs: 'prueba',
  items: [{ producto: 'PACA_AGUA', producido: 10, stockFinFisico: null }, { producto: 'PACA_HIELO', producido: 0 }],
})
async function alta(trabajadorId: string, turno = 'MANANA') {
  como(adminId, 'ADMIN')
  const r = await crear(req('/api/produccion', { method: 'POST', body: cuerpo(trabajadorId, turno) }))
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
  return (await r.json()).produccion.id as string
}
const ids = async (r: Response) => ((await r.json()).produccion as { trabajadorId: string }[]).map((p) => p.trabajadorId)

describe('#1306 · acceso a Producción por rol', () => {
  beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id })
  afterAll(disconnect)
  beforeEach(async () => {
    await testPrisma.produccionItem.deleteMany({})
    await testPrisma.produccion.deleteMany({})
    await testPrisma.cierreDia.deleteMany({})
  })

  it('la asistente ve el historial, el stock del día y los equipos, y registra producción', async () => {
    const a = await usuario('ASISTENTE')
    const s = await sellador()
    await alta(s.id, 'TARDE')
    como(a.id, 'ASISTENTE')
    expect((await listar(req('/api/produccion'))).status).toBe(200)
    expect((await preview(req('/api/produccion/preview'))).status).toBe(200)
    expect((await equipos(req(`/api/produccion/equipos?selladorId=${s.id}`))).status).toBe(200)
    const r = await crear(req('/api/produccion', { method: 'POST', body: cuerpo(s.id) }))
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
  })

  it('corregir una producción sigue siendo solo del admin', async () => {
    const a = await usuario('ASISTENTE')
    const id = await alta((await sellador()).id)
    como(a.id, 'ASISTENTE')
    expect((await editar(req(`/api/produccion/${id}`, { method: 'PUT', body: { obs: 'x' } }), { params: Promise.resolve({ id }) })).status).toBe(403)
  })

  it('el sellador ve solo su historial, aunque pida el de otro', async () => {
    const uA = await usuario('SELLADOR')
    const sA = await sellador(uA.id)
    const sB = await sellador()
    await alta(sA.id)
    await alta(sB.id)
    como(uA.id, 'SELLADOR')
    const propio = await listar(req('/api/produccion'))
    expect(propio.status).toBe(200)
    expect(await ids(propio)).toEqual([sA.id])
    const ajeno = await listar(req(`/api/produccion?trabajadorId=${sB.id}`))
    expect(ajeno.status).toBe(200)
    expect(await ids(ajeno)).toEqual([sA.id])
  })

  it('un sellador sin ficha de trabajador vinculada no ve producción de nadie', async () => {
    const u = await usuario('SELLADOR')
    await alta((await sellador()).id)
    como(u.id, 'SELLADOR')
    const r = await listar(req('/api/produccion'))
    expect(r.status).toBe(200)
    expect(await ids(r)).toEqual([])
  })

  it('el sellador no registra, no corrige y no ve el stock del día ni los equipos', async () => {
    const u = await usuario('SELLADOR')
    const s = await sellador(u.id)
    const id = await alta(s.id)
    como(u.id, 'SELLADOR')
    expect((await crear(req('/api/produccion', { method: 'POST', body: cuerpo(s.id, 'TARDE') }))).status).toBe(403)
    expect((await editar(req(`/api/produccion/${id}`, { method: 'PUT', body: { obs: 'x' } }), { params: Promise.resolve({ id }) })).status).toBe(403)
    expect((await preview(req('/api/produccion/preview'))).status).toBe(403)
    expect((await equipos(req(`/api/produccion/equipos?selladorId=${s.id}`))).status).toBe(403)
  })
})
