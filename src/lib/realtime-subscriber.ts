import { logger } from './logger'
import { getRealtimeChannel, type RealtimeEvent } from './realtime'

/**
 * Suscriptor Redis compartido por instancia para el SSE de /api/realtime.
 *
 * Antes cada conexión SSE abría su propio cliente Redis (SUBSCRIBE +
 * UNSUBSCRIBE + CLIENT SETINFO) y, como la función vive 30 s, cada pestaña
 * visible lo repetía cada ~35 s. Eso, sumado al limitador en Redis, agotó el
 * plan gratis de Upstash (500K comandos/mes) el 2026-12-23.
 *
 * Ahora la instancia abre UNA conexión, se suscribe UNA vez y reparte cada
 * evento en memoria a las conexiones SSE vivas. La conexión se cierra tras
 * REALTIME_SUBSCRIBER_IDLE_MS sin oyentes, para no dejar sockets colgados en
 * instancias inactivas; las reconexiones normales del navegador (5-30 s) caen
 * dentro de esa gracia y reutilizan la misma suscripción.
 *
 * Si la conexión se cae, node-redis reconecta y vuelve a suscribirse solo
 * (resubscribe), y el keepAlive TCP del socket detecta conexiones muertas.
 */

export const REALTIME_SUBSCRIBER_IDLE_MS = 120_000

export type RealtimeListener = (event: RealtimeEvent) => void

type SubscriberClient = {
  readonly isReady: boolean
  on: (event: 'error', listener: (err: Error) => void) => unknown
  connect: () => Promise<unknown>
  subscribe: (channel: string, listener: (message: string) => void) => Promise<unknown>
  unsubscribe: (channel: string) => Promise<unknown>
  quit: () => Promise<unknown>
  destroy: () => void
}

// node-redis reintenta conectar sin fin si Redis no responde; sin este tope la
// petición SSE se quedaba colgada (QA local 2026-12-28) en vez de responder 503
// para que el navegador reintente y caiga a polling.
const CONNECT_TIMEOUT_MS = 5_000

const listeners = new Set<RealtimeListener>()
let ready: Promise<SubscriberClient | null> | null = null
let current: SubscriberClient | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null

function dispatch(message: string): void {
  let event: RealtimeEvent
  try {
    event = JSON.parse(message) as RealtimeEvent
  } catch (err) {
    logger.error({ err }, 'Failed to parse realtime message')
    return
  }
  for (const listener of [...listeners]) {
    try {
      listener(event)
    } catch (err) {
      // Un stream SSE ya cerrado no debe impedir la entrega a los demás.
      logger.warn({ err: err instanceof Error ? err.message : 'Unknown' }, 'Realtime listener failed')
    }
  }
}

async function openSubscriber(): Promise<SubscriberClient | null> {
  const url = process.env.REDIS_URL
  if (!url) return null

  const { createClient } = await import('redis')
  const client = createClient({
    url,
    disableOfflineQueue: true,
    // Evita CLIENT SETINFO en cada conexión (comandos que no aportan nada).
    disableClientInfo: true,
    socket: { connectTimeout: 5000 },
  }) as unknown as SubscriberClient

  client.on('error', (err: Error) => {
    logger.error({ err }, 'Realtime shared Redis subscriber error')
  })

  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      (async () => {
        await client.connect()
        await client.subscribe(getRealtimeChannel(), dispatch)
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('REALTIME_SUBSCRIBER_CONNECT_TIMEOUT')), CONNECT_TIMEOUT_MS)
      }),
    ])
    return client
  } catch (err) {
    logger.error({ err }, 'Failed to open realtime shared Redis subscriber')
    try {
      // destroy() corta también los reintentos de conexión pendientes.
      client.destroy()
    } catch {
      // Ignorar: el cliente puede no haber llegado a conectar.
    }
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function scheduleIdleClose(): void {
  clearIdleTimer()
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (listeners.size > 0 || !current) return
    const client = current
    current = null
    ready = null
    client.unsubscribe(getRealtimeChannel()).catch(() => {})
    client.quit().catch(() => {})
  }, REALTIME_SUBSCRIBER_IDLE_MS)
}

/**
 * Garantiza que la instancia tiene la suscripción abierta.
 * Devuelve false si Redis no está configurado o no responde; el siguiente
 * llamado vuelve a intentarlo.
 */
export async function ensureRealtimeSubscriber(): Promise<boolean> {
  if (!ready) {
    const attempt = openSubscriber().then((client) => {
      if (!client && ready === attempt) ready = null
      current = client
      return client
    })
    ready = attempt
  }
  const client = await ready
  if (!client) return false
  if (listeners.size === 0) scheduleIdleClose()
  // Reconectando tras una caída: no aceptar conexiones SSE que se quedarían
  // sin eventos; con 503 el navegador reintenta y luego cae a polling.
  return client.isReady
}

/** Registra una conexión SSE viva. Devuelve la función para darla de baja. */
export function addRealtimeListener(listener: RealtimeListener): () => void {
  listeners.add(listener)
  clearIdleTimer()
  return () => {
    if (!listeners.delete(listener)) return
    if (listeners.size === 0) scheduleIdleClose()
  }
}
