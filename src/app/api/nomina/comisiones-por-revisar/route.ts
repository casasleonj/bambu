import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { listarComisionesPorRevisar } from '@/lib/comisiones-por-revisar'

/** #1029 HU-05: comisiones ya pagadas de pedidos anulados que no le corresponden, pendientes de revisión. */
export async function GET() {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN], authResult)
  if (roleCheck instanceof Response) return roleCheck
  try {
    return apiSuccess({ filas: await listarComisionesPorRevisar(prisma) })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error listando comisiones por revisar:')
    return apiError('No se pudieron leer las comisiones por revisar', 500)
  }
}
