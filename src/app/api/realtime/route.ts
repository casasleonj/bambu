import { logger } from '@/lib/logger'
import { requireAuth, requireOwnership } from '@/lib/auth-check'
import { checkRateLimit } from '@/lib/rate-limit'
import type { RealtimeEvent } from '@/lib/realtime'
import { addRealtimeListener, ensureRealtimeSubscriber } from '@/lib/realtime-subscriber'
import { sesionSseVigente } from '@/lib/session-store'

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
  if (!session.user?.id || !session.user.sessionId || !session.user.role) {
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

  const actor = { id: session.user.id, role: session.user.role, sessionId: session.user.sessionId }
  let finalizar = () => {}
  const stream = new ReadableStream({
    start(controller) {
      let cerrado = false
      controller.enqueue(sseEvent('connected', { timestamp: new Date().toISOString() }))

      const onMessage = async (event: RealtimeEvent) => {
        if (cerrado || !event || typeof event.type !== 'string' || typeof event.id !== 'string') return
        const entidad = event.type.startsWith('pedido.') ? 'pedido'
          : event.type.startsWith('embarque.') ? 'embarque' : null
        if (actor.role === 'REPARTIDOR' && !entidad) return
        if (event.type.startsWith('caja.') && !['ADMIN', 'ASISTENTE', 'CONTADOR'].includes(actor.role)) return
        try {
          // Una sesión/rol válido al conectar no autoriza divulgar eventos
          // después de revocación, expiración, baja o cambio de rol.
          if (!(await sesionSseVigente(actor.sessionId, actor.id, actor.role))) {
            finalizar()
            return
          }
          if (cerrado) return
          if (actor.role === 'REPARTIDOR') {
            if (!entidad || !(await requireOwnership(entidad, event.id, actor))) return
            if (cerrado) return
            controller.enqueue(sseEvent('message', { type: event.type, id: event.id, timestamp: event.timestamp }))
            return
          }
          controller.enqueue(sseEvent('message', event))
        } catch (err) {
          if (!cerrado) logger.error({ err }, 'Failed to authorize realtime message')
          finalizar()
        }
      }
      // #1372: conservar una suscripción Redis común; la baja de este
      // listener no desuscribe ni cierra la conexión compartida.
      const removeListener = addRealtimeListener(onMessage)
      const heartbeat = setInterval(() => {
        if (cerrado) return
        try { controller.enqueue(sseEvent('heartbeat', { timestamp: new Date().toISOString() })) }
        catch { finalizar() }
      }, HEARTBEAT_INTERVAL_MS)
      finalizar = () => {
        if (cerrado) return
        cerrado = true
        clearInterval(heartbeat)
        request.signal.removeEventListener('abort', finalizar)
        removeListener()
        try { controller.close() } catch { /* cliente ya canceló */ }
      }

      request.signal.addEventListener('abort', finalizar, { once: true })
      if (request.signal.aborted) finalizar()
    },
    cancel() { finalizar() },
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
