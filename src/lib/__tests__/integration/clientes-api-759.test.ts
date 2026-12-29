import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { prepararBase759, urlBase759 } from './clientes-759-db'
const ctx = vi.hoisted(() => ({ db: null as PrismaClient | null, rol: 'ADMIN' }))
vi.mock('@/lib/prisma', () => ({ get prisma() { if (!ctx.db) throw new Error('Base no inicializada'); return ctx.db } }))
vi.mock('@/lib/auth-check', () => ({
  requireAuth: async () => ({ user: { id: 'sintetico759-api-admin', role: ctx.rol } }),
  requireRole: async (roles: string[]) => roles.includes(ctx.rol) ? { user: { id: 'sintetico759-api-admin', role: ctx.rol } } : new Response(null, { status: 403 }),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
const db = new PrismaClient({ datasources: { db: { url: urlBase759('implementacion') } } })
function request(url: string, body: unknown, method = 'POST') { return new NextRequest(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) }
beforeAll(async () => { await prepararBase759('implementacion'); ctx.db = db }, 90000)
afterAll(() => db.$disconnect())
describe('#759 contrato HTTP con PostgreSQL real', () => {
  it('alta, replay, consulta, modificación y nueva colisión conservan una sola ficha', async () => {
    const { POST } = await import('@/app/api/clientes/route')
    const { GET, PUT } = await import('@/app/api/clientes/[id]/route')
    const body = { nombre: 'Cliente sintético API759', telefono: '3007598001', offlineId: randomUUID() }
    const r = await POST(request('/api/clientes', body)); expect(r.status).toBe(201)
    const id: string = (await r.json()).cliente.id
    const replay = await POST(request('/api/clientes', body)); expect(replay.status).toBe(200)
    expect((await replay.json()).cliente.id).toBe(id)
    const lectura = await GET(request(`/api/clientes/${id}`, null), { params: Promise.resolve({ id }) })
    expect(lectura.status).toBe(200)
    const revision: string = (await lectura.json()).cliente.updatedAt
    const editar = await PUT(request(`/api/clientes/${id}`, { nombre: 'Nombre corregido', updatedAt: revision }, 'PUT'), { params: Promise.resolve({ id }) })
    expect(editar.status).toBe(200)
    const otro = await POST(request('/api/clientes', { ...body, nombre: 'Otro nombre', telefono: '+57 300 759 8001', offlineId: randomUUID() }))
    expect(otro.status).toBe(409)
    expect((await otro.json()).error).toMatchObject({ code: 'CLIENTE_TELEFONO_DUPLICADO', clienteExistente: { id } })
    expect(await db.cliente.count()).toBe(1)
    expect((await db.cliente.findUniqueOrThrow({ where: { id } })).nombre).toBe('Nombre corregido')
  })
  it('edición rechazada no cambia nombre, teléfono ni revisión de la ficha', async () => {
    const a = await db.cliente.create({ data: { nombre: 'A sintético', telefono: '3007598002' } })
    const b = await db.cliente.create({ data: { nombre: 'B sintético', telefono: '3007598003' } })
    const { PUT } = await import('@/app/api/clientes/[id]/route')
    const res = await PUT(request(`/api/clientes/${b.id}`, { telefono: a.telefono, nombre: 'No guardar' }, 'PUT'), { params: Promise.resolve({ id: b.id }) })
    expect(res.status).toBe(409)
    expect(await db.cliente.findUnique({ where: { id: b.id } })).toEqual(b)
    const obsoleto = await PUT(request(`/api/clientes/${b.id}`, { nombre: 'Tampoco guardar', updatedAt: '2020-01-01T00:00:00.000Z' }, 'PUT'), { params: Promise.resolve({ id: b.id }) })
    expect(obsoleto.status).toBe(409)
    expect(await db.cliente.findUnique({ where: { id: b.id } })).toEqual(b)
  })
  it('quick distingue el replay de la nueva alta con teléfono ocupado', async () => {
    const { POST } = await import('@/app/api/clientes/quick/route')
    const body = { nombre: 'Rápido sintético', direccion: 'Dirección sintética', telefono: '3007598004', offlineId: randomUUID() }
    expect((await POST(request('/api/clientes/quick', body))).status).toBe(201)
    expect((await POST(request('/api/clientes/quick', body))).status).toBe(200)
    const rechazado = await POST(request('/api/clientes/quick', { ...body, offlineId: randomUUID(), nombre: 'No seleccionar automáticamente' }))
    expect(rechazado.status).toBe(409)
  })
  it.each([['ADMIN', '3007598011'], ['ASISTENTE', '3007598012'], ['CONTADOR', '3007598013']])('quick conserva alta y replay de oficina para %s', async (rol, telefono) => {
    const { POST } = await import('@/app/api/clientes/quick/route')
    ctx.rol = rol
    try {
      const body = { nombre: 'Alta oficina sintética', telefono, direccion: 'Dirección sintética', offlineId: randomUUID() }
      const creada = await POST(request('/api/clientes/quick', body))
      expect(creada.status).toBe(201)
      const id = (await creada.json()).cliente.id
      const replay = await POST(request('/api/clientes/quick', body))
      expect(replay.status).toBe(200)
      expect((await replay.json()).cliente.id).toBe(id)
      const conflicto = await POST(request('/api/clientes/quick', { ...body, offlineId: randomUUID() }))
      expect(conflicto.status).toBe(409)
      expect((await conflicto.json()).error).toMatchObject({ code: 'CLIENTE_TELEFONO_DUPLICADO', clienteExistente: { id } })
      expect(await db.cliente.count({ where: { offlineId: body.offlineId } })).toBe(1)
    } finally { ctx.rol = 'ADMIN' }
  })
  it('#1362 quick niega al repartidor alta, búsqueda por duplicado y replay sin revelar fichas', async () => {
    const { POST } = await import('@/app/api/clientes/quick/route')
    const original = { nombre: 'Ficha privada sintética', telefono: '3007598020', direccion: 'Dirección sintética', offlineId: randomUUID() }
    const creada = await POST(request('/api/clientes/quick', original))
    expect(creada.status).toBe(201)
    const id = (await creada.json()).cliente.id
    const nueva = { ...original, telefono: '3007598021', offlineId: randomUUID() }
    const antes = await db.cliente.count()
    ctx.rol = 'REPARTIDOR'
    try {
      for (const body of [nueva, { ...original, offlineId: randomUUID() }, original]) {
        const r = await POST(request('/api/clientes/quick', body))
        expect(r.status).toBe(403)
        const respuesta = await r.text()
        expect(respuesta).not.toContain(id)
        expect(respuesta).not.toContain(original.nombre)
        expect(respuesta).not.toContain(original.telefono)
      }
      expect(await db.cliente.count()).toBe(antes)
      expect(await db.cliente.count({ where: { offlineId: nueva.offlineId } })).toBe(0)
    } finally { ctx.rol = 'ADMIN' }
  })

  it('un rol sin permiso no puede crear y no recibe la ficha de un tercero', async () => {
    const { POST } = await import('@/app/api/clientes/route')
    ctx.rol = 'CONTADOR'
    try { expect((await POST(request('/api/clientes', { nombre: 'No autorizado', telefono: '3007598005' }))).status).toBe(403) }
    finally { ctx.rol = 'ADMIN' }
    expect(await db.cliente.count({ where: { telefono: '573007598005' } })).toBe(0)
  })
})
