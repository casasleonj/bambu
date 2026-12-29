import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
const mocks = vi.hoisted(() => ({
  actor: { id: 'u1', role: 'ADMIN', sessionId: 's1' },
  handler: null as null | ((event: { type: string; id: string; timestamp: string; datos?: unknown }) => Promise<void>),
  vigente: vi.fn(), propiedad: vi.fn(),
  add: vi.fn(), remove: vi.fn(),
}))
vi.mock('@/lib/auth-check', () => ({
  requireAuth: async () => ({ user: mocks.actor }),
  requireOwnership: mocks.propiedad,
}))
vi.mock('@/lib/session-store', () => ({ sesionSseVigente: mocks.vigente }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: true }) }))
vi.mock('@/lib/realtime-subscriber', () => ({
  ensureRealtimeSubscriber: async () => true,
  addRealtimeListener: mocks.add,
}))
import { GET } from '@/app/api/realtime/route'

describe('#1362 SSE sesión histórica', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.actor.role = 'ADMIN'
    mocks.handler = null
    mocks.vigente.mockResolvedValue(true)
    mocks.propiedad.mockResolvedValue(true)
    mocks.add.mockImplementation(handler => { mocks.handler = handler; return mocks.remove })
    vi.stubEnv('REDIS_URL','redis://localhost:6379')
  })
  afterEach(() => { vi.unstubAllEnvs() })
  const enviar = async (type: string, id: string) => {
    await mocks.handler!({ type, id, timestamp: 'QA', datos: { privado: 'no divulgar al repartidor' } })
  }
  const conectar = async () => {
    const res = await GET(new Request('http://localhost/api/realtime'))
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    expect((await reader.read()).value).toContain('event: connected')
    return reader
  }
  it('conexión ADMIN no reenvía el siguiente evento cuando se degrada/revoca su sesión', async () => {
    const reader = await conectar()
    await enviar('cliente.created','antes')
    expect((await reader.read()).value).toContain('antes')
    expect(mocks.vigente).toHaveBeenCalledWith('s1','u1','ADMIN')
    mocks.vigente.mockResolvedValue(false)
    await enviar('cliente.created','no-debe-ver')
    expect((await reader.read()).done).toBe(true)
    expect(mocks.remove).toHaveBeenCalledTimes(1)
    await enviar('cliente.created','tardio')
    expect(mocks.vigente).toHaveBeenCalledTimes(2)
  })
  it('driver no consulta sesión para broadcast global y mantiene filtro de propiedad', async () => {
    mocks.actor.role = 'REPARTIDOR'
    const reader = await conectar()
    await enviar('cliente.created','global')
    expect(mocks.vigente).not.toHaveBeenCalled()
    mocks.propiedad.mockResolvedValueOnce(false)
    await enviar('pedido.updated','ajeno')
    await enviar('pedido.updated','propio')
    const evento = (await reader.read()).value
    expect(evento).toContain('propio')
    expect(evento).not.toContain('privado')
    mocks.vigente.mockResolvedValue(false)
    await enviar('pedido.updated','desactivado')
    expect((await reader.read()).done).toBe(true)
  })
  it('error DB o credencial revocada cierra stream sin divulgar invalidación', async () => {
    const reader = await conectar()
    mocks.vigente.mockRejectedValueOnce(new Error('DB indisponible'))
    await enviar('pedido.updated','no-divulgar')
    expect((await reader.read()).done).toBe(true)
    expect(mocks.remove).toHaveBeenCalledTimes(1)
  })
  it('cancelación limpia recursos y no vuelve a consultar sesión', async () => {
    const reader = await conectar()
    await reader.cancel()
    await enviar('pedido.updated','tardio')
    expect(mocks.vigente).not.toHaveBeenCalled()
    expect(mocks.remove).toHaveBeenCalledTimes(1)
  })
})
