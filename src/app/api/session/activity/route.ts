import { NextRequest } from 'next/server'
import { requireAuth } from '@/lib/auth-check'
import { apiError, apiSuccess } from '@/lib/api-response'
import { verifyActiveSession } from '@/lib/session-store'
import { isOfficeIdleRole } from '@/lib/session-limits'
import { sessionUnavailableResponse } from '@/lib/session-status'

/** Un gesto del usuario prolonga su propia sesión; nunca una de otra pestaña/cuenta. */
export async function POST(request: NextRequest) {
  const session = await requireAuth()
  if (session instanceof Response) return session
  if (!isOfficeIdleRole(session.user.role)) return apiError('No permitido para este rol', 403)
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return apiError('Contenido JSON requerido', 415)
  const input: unknown = await request.json().catch(() => null)
  if (!input || typeof input !== 'object' || !('sessionId' in input) || typeof input.sessionId !== 'string') {
    return apiError('Sesión requerida', 400)
  }
  if (!session.user.sessionId || input.sessionId !== session.user.sessionId) {
    return apiError('La sesión cambió', 409)
  }
  const result = await verifyActiveSession(session.user.sessionId, session.user.id!, { humanActivity: true })
  if (result.status === 'unavailable') return sessionUnavailableResponse()
  if (result.status !== 'valid') return apiError('No autorizado', 401)
  if (!isOfficeIdleRole(result.user.role)) return apiError('La sesión cambió', 409)
  return apiSuccess({ expiresAt: result.expiresAt })
}
