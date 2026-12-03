import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { executeInternalFiadoTransfer, fiadoTrasladoActivado } from '@/lib/fiado-traslado-prisma'
import { respuestaDeErrorTraslado } from '@/lib/fiado-traslado-http'
import { AbrirCasoFiadoNoCobradoUseCase, AbrirCasoFiadoError } from '@/modules/embarques/application/use-cases/AbrirCasoFiadoNoCobradoUseCase'

/**
 * POST /api/pedidos/[id]/trasladar-fiado — traslada el saldo exigible de UN pedido a un trabajador (#865 F3).
 * Solo ADMIN/ASISTENTE; el actor y quien autoriza salen de la sesión, nunca del cuerpo. Idempotente por `key`.
 * Mientras la activación esté cerrada en la base responde 503 `TRASLADO_NO_ACTIVADO` y no cambia nada.
 */
const Cuerpo = z.object({
  workerId: z.string().min(1).max(64),
  reason: z.string().trim().min(1).max(4000),
  key: z.string().trim().min(1).max(256),
  version: z.string().min(1).max(64),
}).strict()

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role
  const actorId = auth.user?.id
  if (!actorId) return apiError('No autorizado', 401)
  const { id: pedidoId } = await params

  let json: unknown
  try { json = await request.json() } catch { return apiError('Revisa el responsable y el motivo del traslado.', 400, { code: 'SOLICITUD_INVALIDA' }) }
  const cuerpo = Cuerpo.safeParse(json)
  if (!cuerpo.success) return apiError('Revisa el responsable y el motivo del traslado.', 400, { code: 'SOLICITUD_INVALIDA' })

  if (!fiadoTrasladoActivado()) {
    const cerrado = respuestaDeErrorTraslado(new Error('TRANSFER_ACTIVATION_BLOCKED'))
    if (cerrado) return apiError(cerrado.message, cerrado.status, { code: cerrado.code })
  }

  try {
    const caso = await new AbrirCasoFiadoNoCobradoUseCase().execute({ pedidoId, usuarioId: actorId })
    const resultado = await executeInternalFiadoTransfer(prisma, actorId, {
      pedidoId, caseId: caso.caso.id, workerId: cuerpo.data.workerId, actorId, authorizerId: actorId,
      reason: cuerpo.data.reason, key: cuerpo.data.key, version: cuerpo.data.version,
    })
    return apiSuccess({ debtId: resultado.debtId, monto: resultado.amount / 100 })
  } catch (error) {
    if (error instanceof AbrirCasoFiadoError) {
      if (error.code === 'PEDIDO_NO_ENCONTRADO') return apiError('Pedido no encontrado', 404, { code: error.code })
      return apiError('Este pedido no tiene saldo exigible para trasladar.', 409, { code: error.code })
    }
    const traslado = respuestaDeErrorTraslado(error)
    if (traslado) return apiError(traslado.message, traslado.status, { code: traslado.code })
    logger.error({ err: error instanceof Error ? error.message : 'Unknown', pedidoId }, 'Error trasladando fiado')
    return apiError('No se pudo trasladar. Nada cambió; puedes reintentar.', 500)
  }
}
