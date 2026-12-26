import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { logAudit } from '@/lib/audit'
import { prisma } from '@/lib/prisma'
import { resolverComisionPorRevisar, ResolverComisionError } from '@/lib/comisiones-por-revisar'

const Schema = z.object({ accion: z.enum(['PERDONAR', 'DEUDA']) })

/** #1029 HU-05: el ADMIN perdona o pasa a deuda una comisión por revisar. Nada se descuenta solo. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  const actorId = (authResult as { user?: { id?: string } }).user?.id ?? ''
  try {
    const parsed = Schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return apiError('Elige perdonar o pasar a deuda', 400)
    const r = await prisma.$transaction((tx) => resolverComisionPorRevisar(tx, { id, accion: parsed.data.accion, actorId }))
    logAudit({ entidad: 'ComisionPorRevisar', registroId: id, accion: 'UPDATE', datos: { accion: parsed.data.accion, ...r }, usuarioId: actorId }).catch(() => {})
    return apiSuccess(r)
  } catch (error) {
    if (error instanceof ResolverComisionError) return apiError(error.message, error.status, { code: error.code })
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error resolviendo comisión por revisar:')
    return apiError('No se pudo guardar la revisión', 500)
  }
}
