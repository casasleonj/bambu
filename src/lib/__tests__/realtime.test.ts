import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const createClientMock = vi.fn()
const publishMock = vi.fn()
const onMock = vi.fn()
const connectMock = vi.fn().mockResolvedValue(undefined)
const destroyMock = vi.fn()

vi.mock('redis', () => ({
  createClient: (...args: unknown[]) => {
    createClientMock(...args)
    return {
      on: onMock,
      connect: connectMock,
      publish: publishMock,
      destroy: destroyMock,
    }
  },
}))

describe('realtime publisher', () => {
  const originalRedisUrl = process.env.REDIS_URL
  const originalRealtimeEnabled = process.env.NEXT_PUBLIC_REALTIME_ENABLED

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    process.env.REDIS_URL = 'redis://localhost:6380'
    delete process.env.NEXT_PUBLIC_REALTIME_ENABLED
  })

  afterEach(() => {
    process.env.REDIS_URL = originalRedisUrl
    process.env.NEXT_PUBLIC_REALTIME_ENABLED = originalRealtimeEnabled
  })

  it('publishes a small JSON event to the configured Redis channel', async () => {
    const { publishRealtimeEvent, getRealtimeChannel } = await import('@/lib/realtime')

    await publishRealtimeEvent('pedido.created', 'pedido-123')

    expect(createClientMock).toHaveBeenCalledWith(expect.objectContaining({
      url: 'redis://localhost:6380',
      disableOfflineQueue: true,
      disableClientInfo: true,
    }))
    expect(publishMock).toHaveBeenCalledWith(
      getRealtimeChannel(),
      expect.stringMatching(/"type":"pedido\.created"/),
    )

    const publishedPayload = JSON.parse(publishMock.mock.calls[0][1])
    expect(publishedPayload).toMatchObject({
      type: 'pedido.created',
      id: 'pedido-123',
    })
    expect(typeof publishedPayload.timestamp).toBe('string')
  })

  it('reuses the same Redis publisher client across calls', async () => {
    const { publishRealtimeEvent } = await import('@/lib/realtime')

    await publishRealtimeEvent('cliente.created', 'cliente-1')
    await publishRealtimeEvent('cliente.updated', 'cliente-2')

    expect(createClientMock).toHaveBeenCalledTimes(1)
    expect(publishMock).toHaveBeenCalledTimes(2)
  })

  it('silently no-ops when REDIS_URL is not configured', async () => {
    delete process.env.REDIS_URL
    const { publishRealtimeEvent } = await import('@/lib/realtime')

    await expect(publishRealtimeEvent('pedido.created', 'pedido-123')).resolves.toBeUndefined()
    expect(createClientMock).not.toHaveBeenCalled()
    expect(publishMock).not.toHaveBeenCalled()
  })

  it('survives publish errors without throwing', async () => {
    publishMock.mockRejectedValueOnce(new Error('Redis unavailable'))
    const { publishRealtimeEvent } = await import('@/lib/realtime')

    await expect(publishRealtimeEvent('pedido.created', 'pedido-123')).resolves.toBeUndefined()
  })

  it('silently no-ops when NEXT_PUBLIC_REALTIME_ENABLED=false', async () => {
    process.env.NEXT_PUBLIC_REALTIME_ENABLED = 'false'
    const { publishRealtimeEvent } = await import('@/lib/realtime')

    await expect(publishRealtimeEvent('pedido.created', 'pedido-123')).resolves.toBeUndefined()
    expect(createClientMock).not.toHaveBeenCalled()
    expect(publishMock).not.toHaveBeenCalled()
  })

  it('timestamp is a valid ISO 8601 string', async () => {
    const { publishRealtimeEvent } = await import('@/lib/realtime')

    await publishRealtimeEvent('pedido.created', 'pedido-123')

    const publishedPayload = JSON.parse(publishMock.mock.calls[0][1])
    expect(publishedPayload).toHaveProperty('timestamp')
    expect(typeof publishedPayload.timestamp).toBe('string')
    expect(new Date(publishedPayload.timestamp).toISOString()).toBe(publishedPayload.timestamp)
  })

  it('si Redis no responde al conectar, no deja colgada la mutación que publica', async () => {
    vi.useFakeTimers()
    try {
      connectMock.mockReturnValueOnce(new Promise(() => {}))
      const { publishRealtimeEvent } = await import('@/lib/realtime')
      const pending = publishRealtimeEvent('pedido.created', 'pedido-123')
      await vi.advanceTimersByTimeAsync(6_000)
      await expect(pending).resolves.toBeUndefined()
      expect(publishMock).not.toHaveBeenCalled()
      expect(destroyMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
