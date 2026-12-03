// @tests #865 M3 — POST trasladar-fiado: motivo categorizado y bloqueo por segunda aprobación
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({ auth: vi.fn(), role: vi.fn(), worker: vi.fn(), execute: vi.fn(), abrir: vi.fn() }))
vi.mock('@/lib/auth-check', () => ({ requireAuth: h.auth, requireRole: h.role }))
vi.mock('@/lib/prisma', () => ({ prisma: { trabajador: { findUnique: h.worker } } }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))
vi.mock('@/lib/fiado-traslado-prisma', () => ({ fiadoTrasladoActivado: () => true, executeInternalFiadoTransfer: h.execute }))
vi.mock('@/modules/embarques/application/use-cases/AbrirCasoFiadoNoCobradoUseCase', () => ({
  AbrirCasoFiadoNoCobradoUseCase: class { execute = h.abrir },
  AbrirCasoFiadoError: class extends Error { code = 'X' },
}))

import { POST } from '../route'

const peticion = (body: unknown) => new NextRequest('http://x/api/pedidos/p1/trasladar-fiado', { method: 'POST', body: JSON.stringify(body) })
const ctx = { params: Promise.resolve({ id: 'p1' }) }
const valido = { workerId: 'w1', category: 'NO_COBRO_REPARTIDOR', key: 'k1', version: 'v1' }

beforeEach(() => {
  vi.clearAllMocks()
  h.auth.mockResolvedValue({ user: { id: 'u1' } }); h.role.mockResolvedValue(true)
  h.worker.mockResolvedValue({ rol: 'REPARTIDOR', userId: 'u2' })
  h.abrir.mockResolvedValue({ caso: { id: 'c1' } })
  h.execute.mockResolvedValue({ debtId: 'd1', amount: 1250000 })
})

describe('POST trasladar-fiado (M3)', () => {
  it('guarda la categoría como motivo legible', async () => {
    const res = await POST(peticion({ ...valido, detail: 'no contestó' }), ctx)
    expect(res.status).toBe(200)
    expect(h.execute.mock.calls[0][2]).toMatchObject({ reason: 'No cobró el repartidor: no contestó', workerId: 'w1' })
  })
  it('«Otro» sin detalle y categoría inventada se rechazan', async () => {
    expect((await POST(peticion({ ...valido, category: 'OTRO' }), ctx)).status).toBe(400)
    expect((await POST(peticion({ ...valido, category: 'INVENTADA' }), ctx)).status).toBe(400)
    expect((await POST(peticion({ ...valido, reason: 'libre' }), ctx)).status).toBe(400)
    expect(h.execute).not.toHaveBeenCalled()
  })
  it('responsable administrativo o el mismo que autoriza: se bloquea sin abrir caso ni trasladar', async () => {
    for (const w of [{ rol: 'ADMIN', userId: null }, { rol: 'REPARTIDOR', userId: 'u1' }]) {
      h.worker.mockResolvedValue(w)
      const res = await POST(peticion(valido), ctx)
      expect(res.status).toBe(409)
      expect((await res.json()).error.code).toBe('SEGUNDA_APROBACION_REQUERIDA')
    }
    expect(h.abrir).not.toHaveBeenCalled()
    expect(h.execute).not.toHaveBeenCalled()
  })
})
