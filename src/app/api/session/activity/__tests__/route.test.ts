import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const m = vi.hoisted(() => ({ auth: vi.fn(), verify: vi.fn() }))
vi.mock('@/lib/auth-check', () => ({ requireAuth: m.auth }))
vi.mock('@/lib/session-store', () => ({ verifyActiveSession: m.verify }))

import { POST } from '../route'

const request = (sessionId: string) => new NextRequest('http://localhost/api/session/activity', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId }),
})
beforeEach(() => {
  vi.clearAllMocks()
  m.auth.mockResolvedValue({ user: { id: 'actor', sessionId: 's1', role: 'ADMIN' } })
  m.verify.mockResolvedValue({ status: 'valid', expiresAt: 123, user: { role: 'ADMIN' } })
})
describe('POST actividad de sesión', () => {
  it('renueva por actor y sesión autenticados, nunca por datos arbitrarios del cliente', async () => {
    expect((await POST(request('s1'))).status).toBe(200)
    expect(m.verify).toHaveBeenCalledWith('s1', 'actor', { humanActivity: true })
  })
  it('una petición tardía de otra sesión no renueva la nueva', async () => {
    expect((await POST(request('sesion-anterior'))).status).toBe(409)
    expect(m.verify).not.toHaveBeenCalled()
  })
  it('conserva autoridad de revocación y disponibilidad', async () => {
    m.verify.mockResolvedValueOnce({ status: 'invalid' }).mockResolvedValueOnce({ status: 'unavailable' })
    expect((await POST(request('s1'))).status).toBe(401)
    expect((await POST(request('s1'))).status).toBe(503)
  })
  it('los demás roles no usan el endpoint de oficina', async () => {
    m.auth.mockResolvedValue({ user: { id: 'actor', sessionId: 's1', role: 'REPARTIDOR' } })
    expect((await POST(request('s1'))).status).toBe(403)
    expect(m.verify).not.toHaveBeenCalled()
  })
})
