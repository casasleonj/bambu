import { requireAuth } from '@/lib/auth-check'
import { checkRateLimit } from '@/lib/rate-limit'
import type { RealtimeEvent } from '@/lib/realtime'
import { addRealtimeListener, ensureRealtimeSubscriber } from '@/lib/realtime-subscriber'

// Short-lived SSE fallback: 30s is enough for Pro and keeps cost bounded.
export const maxDuration = 30
export const dynamic = 'force-dynamic'

const HEARTBEAT_INTERVAL_MS = 45_000

/**
 * Server-Sent Events endpoint for realtime updates.
 *
 * Each client opens a long-lived HTTP connection. The instance keeps ONE shared
 * Redis subscription to 'bambu:events' (src/lib/realtime-subscriber.ts) and
 * forwards every published event to the live SSE connections. Before
 * 2026-12-28 each connection opened its own Redis client, which (with the 30 s
 * lifetime and browser reconnects) exhausted the Upstash free quota.
 *
 * Auth: relies on the session cookie automatically sent by the browser for
 * same-origin EventSource requests. We validate it with auth() before keeping
 * the connection open.
 */
export async function GET(request: Request) {
  const session = await requireAuth()
  if (session instanceof Response) {
    // Keep the SSE endpoint's existing anonymous-response contract.
    return session.status === 401 ? new Response('Unauthorized', { status: 401 }) : session
  }
  if (!session?.user?.id) {
    return new Response('Unauthorized', { status: 401 })
  }

  // Rate limit realtime connections per user to prevent runaway consumption
  // from many tabs, aggressive reconnects, or misbehaving clients.
  // Sprint 6 (M6): en lugar de 429 HTTP (que el cliente interpreta como error
  // genérico y reconecta inmediatamente), devolvemos un stream SSE 200 con
  // evento rate_limited + Retry-After y cerramos la conexión.
  const rateLimit = await checkRateLimit(session.user.id, 'realtime')
  if (!rateLimit.allowed) {
    const retryAfter = String(rateLimit.retryAfter ?? 60)
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          sseEvent('rate_limited', { retryAfter: Number(retryAfter) }),
        )
        controller.close()
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'close',
        'Retry-After': retryAfter,
      },
    })
  }

  if (!process.env.REDIS_URL) {
    return new Response('Realtime not configured', { status: 503 })
  }

  const subscriberReady = await ensureRealtimeSubscriber()
  if (!subscriberReady) {
    // Redis caído o sin cupo: el cliente reintenta y luego cae a polling.
    return new Response('Realtime unavailable', { status: 503 })
  }

  const role = session.user.role ?? ''
  let removeListener: (() => void) | null = null
  let heartbeat: ReturnType<typeof setInterval> | null = null

  const cleanup = () => {
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    if (removeListener) {
      removeListener()
      removeListener = null
    }
  }

  const stream = new ReadableStream({
    start(controller) {
      // Send initial connection ack so the client knows it's alive.
      controller.enqueue(sseEvent('connected', { timestamp: new Date().toISOString() }))

      removeListener = addRealtimeListener((event: RealtimeEvent) => {
        if (event.type.startsWith('caja.') && !['ADMIN', 'ASISTENTE', 'CONTADOR'].includes(role)) return
        try {
          controller.enqueue(sseEvent('message', event))
        } catch {
          // Stream ya cerrado: darse de baja.
          cleanup()
        }
      })

      heartbeat = setInterval(() => {
        try {
          controller.enqueue(sseEvent('heartbeat', { timestamp: new Date().toISOString() }))
        } catch {
          cleanup()
        }
      }, HEARTBEAT_INTERVAL_MS)

      // Cleanup when the client disconnects or the function times out.
      request.signal.addEventListener('abort', cleanup, { once: true })
    },
    cancel() {
      cleanup()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  })
}

function sseEvent(eventName: string, data: unknown): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`
}
