/**
 * Revoke the current active session on the backend before signing out.
 *
 * This is defense-in-depth: the server-side `events.signOut` handler also
 * revokes the session, but in JWT-only flows the client-side signOut request
 * may not always carry the token (e.g. if the session was already invalidated
 * by device limits). Calling this first ensures the row is deleted.
 */
import { signOut } from 'next-auth/react'
import { withAuthCookieLock } from './auth-cookie-lock'
import { markIntentionalSignOut, resetIntentionalSignOut } from './auth-events'
import { purgeSWCache } from './purge-sw-cache'
import { unsubscribePushOnLogout } from './push-cleanup'
import { SessionChangedError } from './session-status'

export async function revokeSessionOnLogout(expectedSessionId?: string): Promise<void> {
  if (typeof window === 'undefined') return

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await fetch('/api/auth/logout-session', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', ...(expectedSessionId ? { 'x-session-id': expectedSessionId } : {}) },
      signal: controller.signal,
    })
    if (response.status === 409) throw new SessionChangedError()
    if (!response.ok) throw new Error('No se pudo confirmar el cierre de sesión')
    const result: unknown = await response.json()
    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) {
      throw new Error('No se pudo confirmar el cierre de sesión')
    }
  } finally {
    clearTimeout(timer)
  }
}

export const LOGOUT_CLEANUP_TIMEOUT_MS = 10_000

/** #812: ruta RELATIVA; el navegador la resuelve contra el origen en que está el usuario. */
export const LOGOUT_DESTINATION = '/login?reason=signedout'

/** Tras signOut, la sesión del navegador no debe seguir autenticada (cookie borrada o token ya revocado). */
async function assertSignedOut(): Promise<void> {
  const response = await fetch('/api/auth/session', { cache: 'no-store', credentials: 'same-origin' })
  if (!response.ok) throw new Error('No se pudo confirmar el cierre de sesión')
  const body: unknown = await response.json().catch(() => null)
  const user = body && typeof body === 'object' && 'user' in body ? body.user : null
  if (user && typeof user === 'object' && 'id' in user && user.id) {
    throw new Error('No se pudo confirmar el cierre de sesión')
  }
}

export async function logoutSafely(
  expectedSessionId?: string,
  navigate: (path: string) => void = path => window.location.replace(path),
): Promise<void> {
  // The visible deadline is deliberately separate from the lock lifetime.
  // A browser cleanup operation may not be abortable. On timeout the caller
  // can show a retry, but no later cookie writer may start until it settles.
  const controller = new AbortController()
  let rejectDeadline!: (error: Error) => void
  const deadline = new Promise<never>((_, reject) => { rejectDeadline = reject })
  const operation = withAuthCookieLock(async () => {
    markIntentionalSignOut()
    try {
      await revokeSessionOnLogout(expectedSessionId)
      const timer = setTimeout(() => {
        const error = new Error('No se pudo confirmar el cierre de sesión')
        controller.abort(error)
        rejectDeadline(error)
      }, LOGOUT_CLEANUP_TIMEOUT_MS)
      try {
        await unsubscribePushOnLogout(controller.signal)
        controller.signal.throwIfAborted()
        await purgeSWCache(controller.signal)
        controller.signal.throwIfAborted()
      } finally {
        clearTimeout(timer)
      }
      // Never run a late signOut after a visible cleanup timeout.
      // #812: sin redirect de Auth.js (su URL usa el host de escucha del servidor, p. ej. 0.0.0.0).
      // Se revoca por Auth.js y se navega con ruta relativa, que conserva el dominio del usuario.
      const result = await signOut({ redirect: false })
      if (typeof result?.url !== 'string' || !result.url) throw new Error('No se pudo confirmar el cierre de sesión')
      await assertSignedOut()
      navigate(LOGOUT_DESTINATION)
    } catch (error) {
      resetIntentionalSignOut()
      throw error
    }
  })
  await Promise.race([operation, deadline])
}
