// @tests #865 F3d — GET /api/pedidos/trasladados: solo ADMIN/ASISTENTE y solo lectura
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ auth: vi.fn(), role: vi.fn(), findMany: vi.fn() }))
vi.mock('@/lib/auth-check', () => ({ requireAuth: h.auth, requireRole: h.role }))
vi.mock('@/lib/prisma', () => ({ prisma: { fiadoTraslado: { findMany: h.findMany } } }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { GET } from '../route'

beforeEach(() => { vi.clearAllMocks(); h.auth.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN' } }); h.role.mockResolvedValue(true) })

describe('GET /api/pedidos/trasladados', () => {
  it('rechaza roles sin permiso sin consultar datos', async () => {
    h.role.mockResolvedValue(new Response(null, { status: 403 }))
    const res = await GET()
    expect(res.status).toBe(403)
    expect(h.findMany).not.toHaveBeenCalled()
    expect(h.role.mock.calls[0][0]).toEqual(['ADMIN', 'ASISTENTE'])
  })
  it('devuelve la lista armada', async () => {
    h.findMany.mockResolvedValue([])
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).items).toEqual([])
  })
  it('responde 500 si la lectura falla', async () => {
    h.findMany.mockRejectedValue(new Error('db'))
    expect((await GET()).status).toBe(500)
  })
})
