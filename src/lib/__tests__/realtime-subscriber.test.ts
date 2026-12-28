// @tests suscriptor Redis compartido del tiempo real (cupo Upstash, 2026-12-28)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

type MessageHandler = (message: string) => void

function makeFakeRedis(opts: { failConnect?: number; hangConnect?: boolean } = {}) {
  let failuresLeft = opts.failConnect ?? 0
  const handlers: MessageHandler[] = []
  const clients: Array<{
    connect: ReturnType<typeof vi.fn>
    subscribe: ReturnType<typeof vi.fn>
    unsubscribe: ReturnType<typeof vi.fn>
    quit: ReturnType<typeof vi.fn>
    destroy: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
    isReady: boolean
  }> = []
  const createClient = vi.fn((_options: unknown) => {
    const client = {
      isReady: false,
      on: vi.fn(),
      destroy: vi.fn(),
      connect: vi.fn(async () => {
        if (opts.hangConnect) return new Promise(() => {})
        if (failuresLeft > 0) {
          failuresLeft -= 1
          throw new Error('connect failed')
        }
        client.isReady = true
      }),
      subscribe: vi.fn(async (_channel: string, handler: MessageHandler) => {
        handlers.push(handler)
      }),
      unsubscribe: vi.fn(async () => {}),
      quit: vi.fn(async () => {}),
    }
    clients.push(client)
    return client
  })
  return { createClient, clients, emit: (m: string) => handlers.forEach((h) => h(m)) }
}

describe('suscriptor compartido de tiempo real', () => {
  const ORIGINAL_ENV = process.env

  beforeEach(() => {
    vi.resetModules()
    process.env = { ...ORIGINAL_ENV, REDIS_URL: 'redis://fake-host:6379' }
  })

  afterEach(() => {
    process.env = ORIGINAL_ENV
    vi.doUnmock('redis')
    vi.useRealTimers()
  })

  it('varias conexiones SSE comparten UN cliente Redis y UNA suscripción', async () => {
    const fake = makeFakeRedis()
    vi.doMock('redis', () => ({ createClient: fake.createClient }))
    const { ensureRealtimeSubscriber, addRealtimeListener } = await import('@/lib/realtime-subscriber')

    expect(await ensureRealtimeSubscriber()).toBe(true)
    expect(await ensureRealtimeSubscriber()).toBe(true)
    const a = vi.fn()
    const b = vi.fn()
    addRealtimeListener(a)
    addRealtimeListener(b)

    expect(fake.createClient).toHaveBeenCalledTimes(1)
    expect(fake.clients[0].subscribe).toHaveBeenCalledTimes(1)

    const event = { type: 'pedido.updated', id: 'p1', timestamp: '2026-12-28T00:00:00.000Z' }
    fake.emit(JSON.stringify(event))
    expect(a).toHaveBeenCalledWith(event)
    expect(b).toHaveBeenCalledWith(event)
  })

  it('no envía CLIENT SETINFO al conectar (disableClientInfo)', async () => {
    const fake = makeFakeRedis()
    vi.doMock('redis', () => ({ createClient: fake.createClient }))
    const { ensureRealtimeSubscriber } = await import('@/lib/realtime-subscriber')
    await ensureRealtimeSubscriber()
    expect(fake.createClient.mock.calls[0][0]).toMatchObject({ disableClientInfo: true })
  })

  it('un mensaje malformado no rompe a los demás oyentes', async () => {
    const fake = makeFakeRedis()
    vi.doMock('redis', () => ({ createClient: fake.createClient }))
    const { ensureRealtimeSubscriber, addRealtimeListener } = await import('@/lib/realtime-subscriber')
    await ensureRealtimeSubscriber()
    const a = vi.fn(() => {
      throw new Error('stream cerrado')
    })
    const b = vi.fn()
    addRealtimeListener(a)
    addRealtimeListener(b)
    fake.emit('{no-json')
    expect(a).not.toHaveBeenCalled()
    fake.emit(JSON.stringify({ type: 'pago.created', id: 'x', timestamp: 't' }))
    expect(b).toHaveBeenCalledTimes(1)
  })

  it('si la conexión falla devuelve false y el siguiente intento reintenta', async () => {
    const fake = makeFakeRedis({ failConnect: 1 })
    vi.doMock('redis', () => ({ createClient: fake.createClient }))
    const { ensureRealtimeSubscriber } = await import('@/lib/realtime-subscriber')
    expect(await ensureRealtimeSubscriber()).toBe(false)
    expect(await ensureRealtimeSubscriber()).toBe(true)
    expect(fake.createClient).toHaveBeenCalledTimes(2)
  })

  it('sin REDIS_URL no crea cliente', async () => {
    process.env = { ...ORIGINAL_ENV, REDIS_URL: '' }
    const fake = makeFakeRedis()
    vi.doMock('redis', () => ({ createClient: fake.createClient }))
    const { ensureRealtimeSubscriber } = await import('@/lib/realtime-subscriber')
    expect(await ensureRealtimeSubscriber()).toBe(false)
    expect(fake.createClient).not.toHaveBeenCalled()
  })

  it('cierra la suscripción tras un rato sin oyentes y la reabre si vuelve alguien', async () => {
    vi.useFakeTimers()
    const fake = makeFakeRedis()
    vi.doMock('redis', () => ({ createClient: fake.createClient }))
    const { ensureRealtimeSubscriber, addRealtimeListener, REALTIME_SUBSCRIBER_IDLE_MS } = await import('@/lib/realtime-subscriber')
    await ensureRealtimeSubscriber()
    const off = addRealtimeListener(vi.fn())
    off()

    // Una reconexión dentro de la gracia reutiliza el mismo cliente.
    await vi.advanceTimersByTimeAsync(REALTIME_SUBSCRIBER_IDLE_MS - 1_000)
    await ensureRealtimeSubscriber()
    const off2 = addRealtimeListener(vi.fn())
    expect(fake.createClient).toHaveBeenCalledTimes(1)
    off2()

    await vi.advanceTimersByTimeAsync(REALTIME_SUBSCRIBER_IDLE_MS + 1_000)
    expect(fake.clients[0].quit).toHaveBeenCalledTimes(1)

    await ensureRealtimeSubscriber()
    expect(fake.createClient).toHaveBeenCalledTimes(2)
  })

  it('si Redis no responde al conectar falla rápido (no deja la conexión SSE colgada)', async () => {
    vi.useFakeTimers()
    const fake = makeFakeRedis({ hangConnect: true })
    vi.doMock('redis', () => ({ createClient: fake.createClient }))
    const { ensureRealtimeSubscriber } = await import('@/lib/realtime-subscriber')
    const pending = ensureRealtimeSubscriber()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(await pending).toBe(false)
    expect(fake.clients[0].destroy).toHaveBeenCalledTimes(1)
  })

  it('mientras el cliente compartido está reconectando no acepta conexiones nuevas', async () => {
    const fake = makeFakeRedis()
    vi.doMock('redis', () => ({ createClient: fake.createClient }))
    const { ensureRealtimeSubscriber, addRealtimeListener } = await import('@/lib/realtime-subscriber')
    await ensureRealtimeSubscriber()
    addRealtimeListener(vi.fn())
    fake.clients[0].isReady = false
    expect(await ensureRealtimeSubscriber()).toBe(false)
    fake.clients[0].isReady = true
    expect(await ensureRealtimeSubscriber()).toBe(true)
    expect(fake.createClient).toHaveBeenCalledTimes(1)
  })
})
