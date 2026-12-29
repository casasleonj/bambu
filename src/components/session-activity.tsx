'use client'

import { useEffect } from 'react'
import { useSession } from 'next-auth/react'
import { AUTH_EXPIRED_EVENT, isIntentionalSignOut } from '@/lib/auth-events'
import { isOfficeIdleRole } from '@/lib/session-limits'

const MIN_ACTIVITY_INTERVAL_MS = 60_000
const EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

/** Solo acciones humanas, sin timers de renovación ni eventos de foco/polling. */
export function SessionActivity() {
  const { data: session } = useSession()
  const id = session?.user?.id
  const sessionId = session?.user?.sessionId
  const role = session?.user?.role
  useEffect(() => {
    if (!id || !sessionId || !isOfficeIdleRole(role)) return
    let lastSent = -Infinity
    let inFlight = false
    let cancelled = false
    let controller: AbortController | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    const activity = (event: Event) => {
      if (!event.isTrusted || cancelled || inFlight || isIntentionalSignOut ||
          !navigator.onLine || document.visibilityState !== 'visible') return
      const now = performance.now()
      if (now - lastSent < MIN_ACTIVITY_INTERVAL_MS) return
      lastSent = now
      inFlight = true
      controller = new AbortController()
      timeout = setTimeout(() => controller?.abort(), 10_000)
      void fetch('/api/session/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({ sessionId }),
      }).then(response => {
        if (!cancelled && !isIntentionalSignOut && (response.status === 401 || response.status === 409)) {
          window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail: { statusCode: response.status, url: '/api/session/activity' } }))
        }
      }).catch(() => { /* La desconexión no renueva ni revoca por sí sola. */ })
        .finally(() => { clearTimeout(timeout); inFlight = false })
    }
    for (const event of EVENTS) window.addEventListener(event, activity, { capture: true, passive: true })
    return () => {
      cancelled = true
      clearTimeout(timeout)
      controller?.abort()
      for (const event of EVENTS) window.removeEventListener(event, activity, true)
    }
  }, [id, sessionId, role])
  return null
}
