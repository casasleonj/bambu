import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  obtener: vi.fn(),
  findFirst: vi.fn(),
}))
vi.mock('@/lib/auth-check', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('@/lib/prisma', () => ({ prisma: { trabajador: { findFirst: mocks.findFirst } } }))
vi.mock('@/lib/deuda-trabajador-resumen', () => ({ obtenerDeudasPendientes: mocks.obtener }))

import { GET } from '../route'

const pedir = (rol: string) => {
  mocks.requireAuth.mockResolvedValue({ user: { id: 'u1', role: rol } })
  return GET(new NextRequest('http://x/api/trabajadores/t1/deudas-pendientes'), { params: Promise.resolve({ id: 't1' }) })
}

describe('GET deudas-pendientes · origen del traslado (#865 F3c)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.obtener.mockResolvedValue(new Map())
    mocks.findFirst.mockResolvedValue({ id: 't1' })
  })
  it.each(['ADMIN', 'ASISTENTE', 'CONTADOR'])('%s pide el origen (quién registró y autorizó)', async (rol) => {
    await pedir(rol)
    expect(mocks.obtener).toHaveBeenCalledWith(expect.anything(), ['t1'], { conOrigen: true })
  })
  it('el trabajador viendo lo suyo NO recibe el origen', async () => {
    await pedir('REPARTIDOR')
    expect(mocks.obtener).toHaveBeenCalledWith(expect.anything(), ['t1'], { conOrigen: false })
  })
  it('un trabajador ajeno sigue recibiendo 403 y no se lee nada', async () => {
    mocks.findFirst.mockResolvedValue(null)
    const res = await pedir('REPARTIDOR')
    expect(res.status).toBe(403)
    expect(mocks.obtener).not.toHaveBeenCalled()
  })
})
