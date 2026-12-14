import { prisma } from '@/lib/prisma'
import { requireAuth } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { todayStringBogota } from '@/lib/dates'
import { startOfDayInBogota } from '@/lib/date-helpers'

/**
 * GET /api/cierre/estado-hoy — #1222 fase 2: si HOY (Bogotá) ya tiene cierre guardado y a qué hora. Lo usan
 * «Registrar entrega» y «Cobrar fiado» para avisar que lo que se registre ahora queda «Después del cierre».
 * Solo la hora: ninguna cifra del cierre. Solo lectura.
 */
export async function GET() {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  try {
    const hoy = todayStringBogota()
    const cierre = await prisma.cierreDia.findUnique({
      where: { fecha: startOfDayInBogota(hoy) },
      select: { horaCierre: true, createdAt: true },
    })
    return apiSuccess({
      hoy,
      cerrado: cierre !== null,
      horaCierre: cierre ? (cierre.horaCierre ?? cierre.createdAt).toISOString() : null,
    })
  } catch (error) {
    logger.error({ err: error }, 'cierre/estado-hoy: no se pudo leer')
    return apiError('No se pudo saber si hoy ya se cerró.', 500)
  }
}
