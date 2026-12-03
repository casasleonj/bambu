import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import { requireCronSecret } from '@/lib/cron-auth'
import { sincronizarTareasCobro } from '@/lib/fiados/cobro-semanal-db'

/**
 * POST /api/cron/cobro-fiados-semanal (#1060 D10 fase 4)
 * Crea la tarea de cobro a los 7 días del vencimiento y la escala a los dueños a los 14.
 * Solo escribe TareaCobroFiado; nunca toca saldos. Protegido con CRON_SECRET.
 */
export async function POST(request: NextRequest) {
  const authError = requireCronSecret(request)
  if (authError) return authError
  try {
    return apiSuccess(await sincronizarTareasCobro(prisma, new Date()))
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error en el cobro semanal de fiados (D10)')
    return apiError('Error en el cobro semanal de fiados', 500)
  }
}
