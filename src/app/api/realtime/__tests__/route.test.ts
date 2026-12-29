// @tests /api/realtime SSE rate_limited contract (M5)

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { GET } from '@/app/api/realtime/route'

async function readResponseBody(res: Response): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: (Uint8Array | string)[] = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  return chunks.map((c) => (typeof c === 'string' ? c : new TextDecoder().decode(c))).join('')
}

vi.mock('@/lib/auth', () => ({
  auth: vi.fn(),
}))

vi.mock('@/lib/session-store', () => ({ sesionSseVigente: vi.fn(async () => true) }))
vi.mock('@/lib/auth-check', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/auth-check')>(),
  requireOwnership: vi.fn(async () => true),
}))

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(),
}))

vi.mock('@/lib/realtime', () => ({
  getRealtimeChannel: vi.fn(() => 'bambu:events'),
}))

const sharedListeners = new Set<(event: { type: string; id: string; timestamp: string }) => void>()
vi.mock('@/lib/realtime-subscriber', () => ({
  ensureRealtimeSubscriber: vi.fn(async () => true),
  addRealtimeListener: vi.fn((listener: (event: { type: string; id: string; timestamp: string }) => void) => {
    sharedListeners.add(listener)
    return () => sharedListeners.delete(listener)
  }),
}))

const createClient = vi.fn()
vi.mock('redis', () => ({ createClient }))

import { auth } from '@/lib/auth'
import { SessionUnavailableError } from '@/lib/session-status'
import { checkRateLimit } from '@/lib/rate-limit'
import { ensureRealtimeSubscriber, addRealtimeListener } from '@/lib/realtime-subscriber'
import type { Session } from 'next-auth'

async function readUntil(res: Response, needle: string): Promise<string> {
  const reader = res.body!.getReader()
  let text = ''
  while (!text.includes(needle)) {
    const { done, value } = await reader.read()
    if (done) break
    text += typeof value === 'string' ? value : new TextDecoder().decode(value)
  }
  reader.releaseLock()
  return text
}

describe('M5: /api/realtime rate-limit contract', () => {
  const mockedAuth = vi.mocked(auth as unknown as () => Promise<Session | null>)
  const mockedCheckRateLimit = vi.mocked(checkRateLimit)

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('retorna 401 cuando no hay sesión', async () => {
    mockedAuth.mockResolvedValue(null)
    const res = await GET(new Request('http://localhost/api/realtime'))
    expect(res.status).toBe(401)
    expect(await res.text()).toBe('Unauthorized')
  })

  it('retorna 503 sin abrir SSE si la verificación está indisponible', async () => {
    mockedAuth.mockRejectedValueOnce(new SessionUnavailableError())
    const res = await GET(new Request('http://localhost/api/realtime'))
    expect(res.status).toBe(503)
    expect(mockedCheckRateLimit).not.toHaveBeenCalled()
  })

  it('retorna 503 cuando no hay REDIS_URL y rate limit permite', async () => {
    mockedAuth.mockResolvedValue({ user: { id: 'user-1', sessionId:'s1', role:'ADMIN' } } as unknown as Session)
    mockedCheckRateLimit.mockResolvedValue({
      allowed: true,
      limit: 6,
      remaining: 5,
      resetTime: new Date(),
    })
    vi.stubEnv('REDIS_URL', '')

    const res = await GET(new Request('http://localhost/api/realtime'))
    expect(res.status).toBe(503)
    expect(await res.text()).toBe('Realtime not configured')
  })

  it('retorna 200 SSE con evento rate_limited cuando checkRateLimit bloquea', async () => {
    mockedAuth.mockResolvedValue({ user: { id: 'user-1', sessionId:'s1', role:'ADMIN' } } as unknown as Session)
    mockedCheckRateLimit.mockResolvedValue({
      allowed: false,
      limit: 6,
      remaining: 0,
      resetTime: new Date(Date.now() + 60_000),
      retryAfter: 60,
    })

    const res = await GET(new Request('http://localhost/api/realtime'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    expect(res.headers.get('Connection')).toBe('close')
    expect(res.headers.get('Retry-After')).toBe('60')

    const body = await readResponseBody(res)
    expect(body).toContain('event: rate_limited')
    expect(body).toContain('"retryAfter":60')
  })

  it('usa user.id como identificador de rate limit', async () => {
    mockedAuth.mockResolvedValue({ user: { id: 'user-42', sessionId:'s42', role:'ADMIN' } } as unknown as Session)
    mockedCheckRateLimit.mockResolvedValue({
      allowed: false,
      limit: 6,
      remaining: 0,
      resetTime: new Date(Date.now() + 30_000),
      retryAfter: 30,
    })

    await GET(new Request('http://localhost/api/realtime'))
    expect(mockedCheckRateLimit).toHaveBeenCalledWith('user-42', 'realtime')
  })

  describe('suscriptor Redis compartido (cupo Upstash)', () => {
    const allowed = { allowed: true, limit: 6, remaining: 5, resetTime: new Date() }

    beforeEach(() => {
      sharedListeners.clear()
      vi.stubEnv('REDIS_URL', 'redis://fake-host:6379')
      mockedCheckRateLimit.mockResolvedValue(allowed)
    })

    it('no abre un cliente Redis propio por conexión: usa el suscriptor compartido', async () => {
      mockedAuth.mockResolvedValue({ user: { id: 'user-1', sessionId: 's1', role: 'ADMIN' } } as unknown as Session)
      const res = await GET(new Request('http://localhost/api/realtime'))
      expect(res.status).toBe(200)
      const text = await readUntil(res, 'event: connected')
      expect(text).toContain('event: connected')
      expect(createClient).not.toHaveBeenCalled()
      expect(vi.mocked(ensureRealtimeSubscriber)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(addRealtimeListener)).toHaveBeenCalledTimes(1)
      expect(sharedListeners.size).toBe(1)

      await res.body!.cancel()
      expect(sharedListeners.size).toBe(0)
    })

    it('dos streams comparten suscripción y cancelar uno conserva el listener restante', async () => {
      mockedAuth.mockResolvedValue({ user: { id: 'user-1', sessionId: 's1', role: 'ADMIN' } } as unknown as Session)
      const a = await GET(new Request('http://localhost/api/realtime'))
      const b = await GET(new Request('http://localhost/api/realtime'))
      expect(sharedListeners.size).toBe(2)
      expect(createClient).not.toHaveBeenCalled()
      await a.body!.cancel()
      expect(sharedListeners.size).toBe(1)
      await readUntil(b, 'event: connected')
      const [listener] = [...sharedListeners]
      listener({ type: 'pedido.updated', id: 'p2', timestamp: 't' })
      expect(await readUntil(b, '"p2"')).toContain('pedido.updated')
      await b.body!.cancel()
      expect(sharedListeners.size).toBe(0)
    })

    it('retorna 503 si el suscriptor compartido no está disponible (Redis caído o sin cupo)', async () => {
      mockedAuth.mockResolvedValue({ user: { id: 'user-1', sessionId: 's1', role: 'ADMIN' } } as unknown as Session)
      vi.mocked(ensureRealtimeSubscriber).mockResolvedValueOnce(false)
      const res = await GET(new Request('http://localhost/api/realtime'))
      expect(res.status).toBe(503)
      expect(vi.mocked(addRealtimeListener)).not.toHaveBeenCalled()
    })

    it('reenvía eventos y oculta los de caja a roles sin permiso', async () => {
      mockedAuth.mockResolvedValue({ user: { id: 'user-2', sessionId: 's2', role: 'REPARTIDOR' } } as unknown as Session)
      const res = await GET(new Request('http://localhost/api/realtime'))
      await readUntil(res, 'event: connected')
      const [listener] = [...sharedListeners]
      listener({ type: 'caja.updated', id: 'c1', timestamp: 't' })
      listener({ type: 'pedido.updated', id: 'p1', timestamp: 't' })
      const text = await readUntil(res, '"p1"')
      expect(text).toContain('"pedido.updated"')
      expect(text).not.toContain('caja.updated')
      await res.body!.cancel()
    })
  })
})
