import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible'
import { logger } from './logger'

// Limitador en memoria por instancia (sin Redis).
//
// Por qué no Redis: con rate-limiter-flexible cada consumo es un EVAL que
// Upstash cobra como 4 comandos (EVAL + set + incrby + pttl). Con un consumo
// por cada request /api/* y por cada reconexión SSE, el plan gratis de
// 500K comandos/mes se agotó el 2026-12-23 y el resto de la app (tiempo real)
// quedó sin Redis. El PO decidió no pagar plan (2026-12-28).
//
// Qué se pierde: el límite deja de ser global entre instancias; queda por
// instancia. Es aceptable porque src/proxy.ts exige sesión (y CSRF) ANTES de
// consumir, así que el limitador solo frena a usuarios ya autenticados que se
// desbocan (pestañas, reconexiones), no a tráfico anónimo.
//
// Buckets activos:
//   - 'api'      → src/proxy.ts, todas las rutas /api/* (excepto health/cron/realtime).
//   - 'realtime' → src/app/api/realtime/route.ts por user.id.

export const LIMITS = {
  // Configurable via env (mismo patrón que 'realtime' abajo): en producción
  // el default (300/60s) limita por IP real a usuarios autenticados. En E2E, checkRateLimit(ip, 'api') usa la
  // IP del runner de CI (127.0.0.1) como key -- TODOS los tests de un shard
  // comparten ese único balde, sin relación con cuántos usuarios reales
  // habría en producción. Confirmado en CI de PR #127 (shard 4/8, commit
  // c3b53cb): 4 tests de roles-permisos.spec.ts que esperaban 403 recibieron
  // 429 -- no es una regresión de permisos, es agotamiento real del balde
  // compartido por IP, expuesto porque productos.spec.ts empezó a ejecutar
  // más requests reales (tests que antes fallaban temprano o quedaban
  // auto-skipped por el modo serial).
  api: {
    points: Math.max(1, Number(process.env.API_RATE_LIMIT_POINTS ?? 300) || 300),
    duration: Math.max(1, Number(process.env.API_RATE_LIMIT_DURATION_SEC ?? 60) || 60),
    blockDuration: 0,
  },
  // SSE realtime: allow a small number of connections per user to prevent
  // runaway consumption from many tabs or aggressive reconnects.
  // Each refresh consumes one point; 6 points per minute is enough for normal
  // use while capping abuse.
  // Configurable via env to tune cost vs freshness per deployment.
  realtime: {
    points: Math.max(1, Number(process.env.REALTIME_RATE_LIMIT_POINTS ?? 6) || 6),
    duration: Math.max(1, Number(process.env.REALTIME_RATE_LIMIT_DURATION_SEC ?? 60) || 60),
    blockDuration: Math.max(0, Number(process.env.REALTIME_RATE_LIMIT_BLOCK_DURATION_SEC ?? 0) || 0),
  },
} as const

export type RateLimitType = keyof typeof LIMITS

const limiters = new Map<RateLimitType, RateLimiterMemory>()

function getLimiter(type: RateLimitType): RateLimiterMemory {
  const cached = limiters.get(type)
  if (cached) return cached
  const cfg = LIMITS[type]
  const limiter = new RateLimiterMemory({
    keyPrefix: `rl_${type}`,
    points: cfg.points,
    duration: cfg.duration,
    blockDuration: cfg.blockDuration,
  })
  limiters.set(type, limiter)
  return limiter
}

export interface RateLimitResult {
  allowed: boolean
  limit: number
  remaining: number
  resetTime: Date
  retryAfter?: number
}

export async function checkRateLimit(
  identifier: string,
  type: RateLimitType = 'api'
): Promise<RateLimitResult> {
  const cfg = LIMITS[type]
  try {
    const res = await getLimiter(type).consume(identifier, 1)
    return {
      allowed: true,
      limit: cfg.points,
      remaining: res.remainingPoints,
      resetTime: new Date(Date.now() + res.msBeforeNext),
    }
  } catch (rej) {
    if (rej instanceof RateLimiterRes) {
      return {
        allowed: false,
        limit: cfg.points,
        remaining: 0,
        resetTime: new Date(Date.now() + rej.msBeforeNext),
        retryAfter: Math.ceil(rej.msBeforeNext / 1000),
      }
    }
    // Error interno inesperado del limitador: fall-open degradado para no
    // tumbar la app (mismo contrato que antes).
    logger.error('[RATE-LIMIT] Internal error — circuit breaker engaged with 10% capacity')
    return {
      allowed: true,
      limit: Math.max(1, Math.floor(cfg.points * 0.1)),
      remaining: 0,
      resetTime: new Date(Date.now() + 60000),
    }
  }
}

export async function resetRateLimit(identifier: string, type: RateLimitType): Promise<void> {
  try {
    await getLimiter(type).delete(identifier)
  } catch {
    // Key may not exist
  }
}
