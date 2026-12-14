import { NextRequest } from 'next/server'
import {
  previewGeneracionRecurrentes,
  generarPedidosRecurrentes,
  realinearRecurrentesAtrasadas,
  esDeHoyOAtrasada,
} from '@/lib/recurrentes'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { requireCronSecret } from '@/lib/cron-auth'
import { prisma } from '@/lib/prisma'
import { USUARIO_SISTEMA } from '@/lib/usuario-sistema'

// Actor técnico del cron (plan de integridad v1.2 §5.E): la generación
// automática nunca se atribuye a una persona.
const SISTEMA_USERNAME = USUARIO_SISTEMA

/**
 * GET|POST /api/cron/generar-recurrentes
 * Corre cada día a las 6:00 a. m. de Bogotá (vercel.json, `0 11 * * *` UTC)
 * y genera los pedidos habituales de hoy.
 *
 * #1235: Vercel Cron llama con GET y envía `Authorization: Bearer
 * <CRON_SECRET>`; con solo POST respondía 405 y nunca generó nada. POST se
 * mantiene para llamadas manuales con `x-cron-secret`. En Next 16 un GET de
 * route handler no se cachea por defecto, y sin el secreto responde 401, así
 * que una precarga o un rastreador no pueden dispararlo.
 */
export async function GET(request: NextRequest) {
  return generarHabitualesDeHoy(request)
}

export async function POST(request: NextRequest) {
  return generarHabitualesDeHoy(request)
}

async function generarHabitualesDeHoy(request: NextRequest) {
  const authError = requireCronSecret(request)
  if (authError) return authError

  try {
    const systemUser = await prisma.user.findUnique({
      where: { username: SISTEMA_USERNAME },
      select: { id: true },
    })
    if (!systemUser) {
      logger.error('[cron generar-recurrentes] SYSTEM user no existe. Corre el seed.')
      return apiError('SYSTEM user no existe. Ejecutar seed primero.', 500)
    }

    const hoy = new Date()
    const realineadas = await realinearRecurrentesAtrasadas(hoy)
    if (realineadas > 0) {
      logger.info({ realineadas }, 'Cron: plantillas atrasadas llevadas a hoy')
    }

    const preview = await previewGeneracionRecurrentes(hoy)

    // El preview mira hasta 2 días adelante; el cron solo genera lo de hoy.
    const decisiones = preview
      .filter(p => esDeHoyOAtrasada(p.proximaFecha, hoy))
      .map(p => ({
        recurrenteId: p.recurrenteId,
        decision: 'NORMAL' as const,
      }))

    if (decisiones.length === 0) {
      return apiSuccess({ message: 'Nada que generar', generados: 0, saltados: 0 })
    }

    const resultado = await generarPedidosRecurrentes(decisiones, hoy, {
      actor: { usuarioId: systemUser.id, proceso: 'cron' },
    })

    logger.info({
      generados: resultado.generados.length,
      saltados: resultado.saltados.length,
      omitidos: resultado.omitidos,
    }, 'Cron: pedidos recurrentes generados')

    return apiSuccess({
      message: `${resultado.generados.length} generados, ${resultado.saltados.length} saltados`,
      generados: resultado.generados.length,
      saltados: resultado.saltados.length,
      // Plantillas no generadas por destino no localizable (con motivo).
      omitidos: resultado.omitidos,
      detalle: resultado.generados,
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Cron error generando recurrentes:')
    return apiError('Error en generacion automatica', 500)
  }
}
