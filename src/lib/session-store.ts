import { prisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { getSessionLimit, getSessionMaxAgeMs, isLoginCapableRole, isOfficeIdleRole } from '@/lib/session-limits'
import { executeSerializableWithRetry } from '@/lib/serializable'
import { logger } from '@/lib/logger'
import type { Role } from '@/lib/constants'
import { esUsuarioSistema } from '@/lib/usuario-sistema'
import { versionCoincide } from '@/lib/credencial-sesion'
import { SessionUnavailableError } from '@/lib/session-status'

export interface EnforceSessionLimitInput {
  usuarioId: string
  rol: Role
  newSessionId: string
  userAgent?: string | null
  ip?: string | null
  dispositivo?: string | null
  slidingMaxAgeMs: number
  /**
   * #988: versión de credencial verificada en el login. Se guarda en la fila de
   * sesión y debe coincidir con User.credencialVersion para que la sesión valga.
   */
  credencialVersion?: number
}

export interface EnforceSessionLimitResult {
  inserted: boolean
  evictedSessionIds: string[]
  expiresAt: Date
  role: Role
  maxAgeMs: number
}

/**
 * Register a new active session and enforce per-role concurrent device limits.
 * Uses Serializable isolation with retries to prevent races during concurrent logins.
 */
export async function enforceSessionLimit(
  input: EnforceSessionLimitInput,
): Promise<EnforceSessionLimitResult> {
  return executeSerializableWithRetry(async (tx) => {
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`
    const user = await tx.user.findUnique({
      where: { id: input.usuarioId },
      select: { activo: true, rol: true, username: true, credencialVersion: true },
    })
    if (!user?.activo || !isLoginCapableRole(user.rol) || esUsuarioSistema(user.username)) {
      throw new Error('La cuenta no puede iniciar sesión')
    }
    // #988: la sesión nace ligada a la versión de credencial verificada en el login.
    // Si el llamador no la aporta se registra la vigente; un reset posterior la invalida igual.
    const credencialVersion = input.credencialVersion ?? user.credencialVersion
    const role = user.rol
    const maxAgeMs = role === input.rol ? input.slidingMaxAgeMs : getSessionMaxAgeMs(role)
    const expiresAt = new Date(now.getTime() + maxAgeMs)

    // 1. Lazy cleanup of expired sessions for this user
    await tx.sesionActiva.deleteMany({
      where: { usuarioId: input.usuarioId, expiresAt: { lte: now } },
    })

    // 2. Fetch active sessions for this user (excluding the new one being inserted)
    const active = await tx.sesionActiva.findMany({
      where: {
        usuarioId: input.usuarioId,
        sessionId: { not: input.newSessionId },
      },
      orderBy: [{ lastActive: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, sessionId: true },
    })

    const limit = getSessionLimit(role)
    const evictedSessionIds: string[] = []

    // 3. Evict least recently used sessions if over the limit
    if (active.length >= limit) {
      const toEvictCount = active.length - limit + 1
      const toEvict = active.slice(0, toEvictCount)
      const evictIds = toEvict.map((s) => s.id)
      await tx.sesionActiva.deleteMany({
        where: { id: { in: evictIds } },
      })
      evictedSessionIds.push(...toEvict.map((s) => s.sessionId))
      logger.info(
        {
          usuarioId: input.usuarioId,
          evictedCount: toEvict.length,
          limit,
          role: input.rol,
        },
        'Sesiones evictadas por límite de dispositivos',
      )
    }

    // 4. Upsert the new session (idempotent in case of retry)
    await tx.sesionActiva.upsert({
      where: { sessionId: input.newSessionId },
      update: {
        rol: role,
        userAgent: input.userAgent,
        ip: input.ip,
        dispositivo: input.dispositivo,
        lastActive: now,
        expiresAt,
      },
      create: {
        usuarioId: input.usuarioId,
        sessionId: input.newSessionId,
        rol: role,
        credencialVersion,
        userAgent: input.userAgent,
        ip: input.ip,
        dispositivo: input.dispositivo,
        createdAt: now,
        lastActive: now,
        expiresAt,
      },
    })

    return { inserted: true, evictedSessionIds, expiresAt, role, maxAgeMs }
  }, 'session/enforce-limit')
}

export type ActiveSessionVerification =
  | { status: 'invalid' }
  | { status: 'unavailable' }
  | {
    status: 'valid'
    expiresAt: number
    maxAgeMs: number
    user: { id: string; role: Role; name: string; mustChangePassword: boolean }
  }

/** One authority for validity and renewal. Never recreates a revoked row. */
export async function verifyActiveSession(sessionId: string, usuarioId: string, options: { humanActivity?: boolean } = {}): Promise<ActiveSessionVerification> {
  try {
    return await executeSerializableWithRetry(async (tx): Promise<ActiveSessionVerification> => {
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`
      const row = await tx.sesionActiva.findUnique({
        where: { sessionId },
        include: { usuario: { select: { id: true, rol: true, activo: true, username: true, nombre: true, apellido: true, mustChangePassword: true, credencialVersion: true } } },
      })
      if (!row || row.usuarioId !== usuarioId || row.expiresAt <= now) return { status: 'invalid' }
      const user = row.usuario
      if (!user.activo || !isLoginCapableRole(user.rol) || esUsuarioSistema(user.username)) {
        // Deactivation is terminal for existing credentials, even if the account is reactivated later.
        await tx.sesionActiva.deleteMany({ where: { usuarioId } })
        return { status: 'invalid' }
      }
      // #988: la credencial cambió (reset administrativo o cambio propio) después de
      // que esta sesión se autenticara. El token deja de valer en el servidor, sin
      // importar cuánta actividad tenga ni cuándo expire.
      if (!versionCoincide({ sesion: row.credencialVersion, usuario: user.credencialVersion })) {
        await tx.sesionActiva.deleteMany({ where: { id: row.id } })
        return { status: 'invalid' }
      }
      const maxAgeMs = getSessionMaxAgeMs(user.rol)
      const changedRole = row.rol !== user.rol
      let expiresAt = row.expiresAt
      let lastActive = row.lastActive
      // En oficina, leer/verificar (SSR, API, polling, SSE) no es actividad
      // humana. En los otros roles conservamos la renovación anterior.
      const office = isOfficeIdleRole(user.rol)
      // Adopción de política: solo filas antiguas todavía vigentes que tienen
      // la ventana de 30min exacta. No mover lastActive ni resucitar expiradas.
      const legacyOffice = office && !changedRole &&
        row.expiresAt.getTime() - row.lastActive.getTime() === 30 * 60_000
      if (office) {
        const deadline = row.lastActive.getTime() + maxAgeMs
        expiresAt = new Date(changedRole || legacyOffice ? deadline : Math.min(deadline, row.expiresAt.getTime()))
        if (expiresAt <= now) {
          // Si el plazo efectivo nuevo es menor que el almacenado (p.ej.
          // REPARTIDOR → ADMIN), invalidar definitivamente esta credencial.
          // Un cambio posterior de rol no puede hacerla válida de nuevo.
          await tx.sesionActiva.deleteMany({ where: { id: row.id, usuarioId, sessionId } })
          return { status: 'invalid' }
        }
      }
      // El primer gesto real de oficina cuenta incluso dentro del primer
      // minuto; el cliente limita sus señales. Un cambio administrativo de
      // rol reconcilia permisos/límite, pero no simula actividad humana.
      if (changedRole) await reconcileRoleInTransaction(tx, usuarioId, user.rol, sessionId, now)
      if ((office && options.humanActivity === true) || (!office && (changedRole || now.getTime() - row.lastActive.getTime() >= 60_000))) {
        expiresAt = new Date(changedRole || office
          ? now.getTime() + maxAgeMs
          : Math.max(row.expiresAt.getTime(), now.getTime() + maxAgeMs))
        lastActive = new Date(Math.max(row.lastActive.getTime(), now.getTime()))
      }
      if (changedRole || expiresAt.getTime() !== row.expiresAt.getTime() || lastActive.getTime() !== row.lastActive.getTime()) {
        const renewed = await tx.sesionActiva.updateMany({
          where: { id: row.id, usuarioId, sessionId, expiresAt: { gt: now } },
          data: { rol: user.rol, lastActive, expiresAt },
        })
        if (renewed.count !== 1) return { status: 'unavailable' }
      }
      return {
        status: 'valid', expiresAt: expiresAt.getTime(), maxAgeMs,
        user: { id: user.id, role: user.rol, name: `${user.nombre} ${user.apellido}`.trim() || user.username, mustChangePassword: user.mustChangePassword },
      }
    }, 'session/verify-and-renew')
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : 'Unknown error' }, 'No se pudo verificar la sesión')
    return { status: 'unavailable' }
  }
}

/**
 * #1362: revalidar una conexión SSE ya abierta antes de divulgar una
 * invalidación. Sólo lectura indexada, usando el reloj de PostgreSQL.
 * No renueva plazos, escribe, reconcilia roles ni abre una transacción por
 * evento: el cliente se reconecta y auth() recupera el rol vigente.
 */
export async function sesionSseVigente(sessionId: string, usuarioId: string, rol: string): Promise<boolean> {
  if (!sessionId || !usuarioId || !isLoginCapableRole(rol)) return false
  const [fila] = await prisma.$queryRaw<Array<{
    rol: string; activo: boolean; username: string; mustChangePassword: boolean
    sesionVersion: number; usuarioVersion: number
  }>>`
    SELECT u.rol, u.activo, u.username, u."mustChangePassword",
      s."credencialVersion" AS "sesionVersion", u."credencialVersion" AS "usuarioVersion"
    FROM "SesionActiva" s
    JOIN "User" u ON u.id = s."usuarioId"
    WHERE s."sessionId" = ${sessionId} AND s."usuarioId" = ${usuarioId}
      AND s."expiresAt" > clock_timestamp()
  `
  return Boolean(fila && fila.activo && fila.rol === rol && !fila.mustChangePassword
    && !esUsuarioSistema(fila.username)
    && versionCoincide({ sesion: fila.sesionVersion, usuario: fila.usuarioVersion }))
}

/**
 * Delete a session by its sessionId (used on explicit logout).
 */
export async function revokeSession(sessionId: string): Promise<boolean> {
  try {
    const result = await prisma.sesionActiva.deleteMany({
      where: { sessionId },
    })
    return result.count > 0
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : 'Unknown error', sessionId },
      'Error revoking session',
    )
    throw new SessionUnavailableError()
  }
}

/**
 * Check if a session exists and has not expired.
 */
export async function sessionExists(sessionId: string): Promise<boolean> {
  try {
    const session = await prisma.sesionActiva.findUnique({
      where: { sessionId },
      select: { expiresAt: true },
    })
    if (!session) return false
    return session.expiresAt > new Date()
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : 'Unknown error', sessionId },
      'Error checking session existence',
    )
    throw new SessionUnavailableError()
  }
}

/**
 * Reconcile sessions after a role change.
 * If the user's new role has a lower limit, evict the oldest sessions.
 */
export async function reconcileSessionsAfterRoleChange(
  usuarioId: string,
  newRole: Role,
  currentSessionId: string,
): Promise<string[]> {
  return executeSerializableWithRetry((tx) => reconcileRoleInTransaction(tx, usuarioId, newRole, currentSessionId, new Date()), 'session/reconcile-role-change')
}

async function reconcileRoleInTransaction(
  tx: Prisma.TransactionClient,
  usuarioId: string,
  newRole: Role,
  currentSessionId: string,
  now: Date,
): Promise<string[]> {
    await tx.sesionActiva.deleteMany({
      where: { usuarioId, expiresAt: { lte: now } },
    })

    const active = await tx.sesionActiva.findMany({
      where: { usuarioId },
      orderBy: [{ lastActive: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, sessionId: true },
    })

    const limit = getSessionLimit(newRole)
    if (active.length <= limit) return []

    // Keep current session if possible; evict oldest others
    const currentIndex = active.findIndex((s) => s.sessionId === currentSessionId)
    const others = active.filter((s) => s.sessionId !== currentSessionId)
    const toEvictCount = active.length - limit
    const toEvict = others.slice(0, toEvictCount)

    // Edge case: current session is the oldest and we still need to evict more
    if (toEvict.length < toEvictCount && currentIndex >= 0) {
      const remaining = active.filter((s) => !toEvict.some((e) => e.id === s.id) && s.sessionId !== currentSessionId)
      const extraNeeded = toEvictCount - toEvict.length
      toEvict.push(...remaining.slice(0, extraNeeded))
    }

    await tx.sesionActiva.deleteMany({
      where: { id: { in: toEvict.map((s) => s.id) } },
    })

    return toEvict.map((s) => s.sessionId)
}

/**
 * Global cleanup of expired sessions. Used by cron.
 */
export async function cleanupExpiredSessions(): Promise<number> {
  try {
    const result = await prisma.sesionActiva.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    })
    return result.count
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : 'Unknown error' },
      'Error cleaning up expired sessions',
    )
    throw error
  }
}
