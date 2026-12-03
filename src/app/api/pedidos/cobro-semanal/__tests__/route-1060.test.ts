// @tests #1060 D10 fase 4 — GET /api/pedidos/cobro-semanal
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ auth: vi.fn(), role: vi.fn(), findMany: vi.fn() }))
vi.mock('@/lib/auth-check', () => ({ requireAuth: h.auth, requireRole: h.role }))
vi.mock('@/lib/prisma', () => ({ prisma: { tareaCobroFiado: { findMany: h.findMany } } }))
vi.mock('@/lib/entregas-exigibles-db', () => ({ leerExigibles: vi.fn(async () => new Map()) }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { GET } from '../route'

beforeEach(() => { vi.clearAllMocks(); h.auth.mockResolvedValue({ user: { id: 'u1' } }); h.role.mockResolvedValue(true) })

describe('GET /api/pedidos/cobro-semanal', () => {
  it('rechaza roles sin permiso sin leer datos', async () => {
    h.role.mockResolvedValue(new Response(null, { status: 403 }))
    expect((await GET()).status).toBe(403)
    expect(h.findMany).not.toHaveBeenCalled()
    expect(h.role.mock.calls[0][0]).toEqual(['ADMIN', 'ASISTENTE'])
  })
  it('lista vacía y error 500', async () => {
    h.findMany.mockResolvedValueOnce([])
    expect((await (await GET()).json()).items).toEqual([])
    h.findMany.mockRejectedValueOnce(new Error('db'))
    expect((await GET()).status).toBe(500)
  })
})
