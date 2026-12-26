import { esConciliacion865Protegida, MENSAJE_CONCILIACION_865_PROTEGIDA, CONCILIACION_865_PROTEGIDA } from '@/lib/fiado-conciliacion-guardas-865'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { executeInternalFiadoTransfer, fiadoTrasladoActivado } from '@/lib/fiado-traslado-prisma'
import { respuestaDeErrorTraslado } from '@/lib/fiado-traslado-http'
import { CATEGORIAS_TRASLADO, componerMotivo, requiereSegundaAprobacion } from '@/lib/fiado-traslado-motivo'
import { AbrirCasoFiadoNoCobradoUseCase, AbrirCasoFiadoError } from '@/modules/embarques/application/use-cases/AbrirCasoFiadoNoCobradoUseCase'

/**
 * POST /api/pedidos/[id]/trasladar-fiado — traslada el saldo exigible de UN pedido a un trabajador (#865 F3).
 * Solo ADMIN/ASISTENTE; el actor y quien autoriza salen de la sesión, nunca del cuerpo. Idempotente por `key`.
 * Mientras la activación esté cerrada en la base responde 503 `TRASLADO_NO_ACTIVADO` y no cambia nada.
 */
const Cuerpo = z.object({
  workerId: z.string().min(1).max(64),
  category: z.enum(CATEGORIAS_TRASLADO),
  detail: z.string().trim().max(3900).optional(),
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

  const reason = componerMotivo(cuerpo.data.category, cuerpo.data.detail)
  if (!reason) return apiError('Describe el motivo cuando eliges «Otro».', 400, { code: 'SOLICITUD_INVALIDA' })

  try {
    // Segunda aprobación (D10): sin flujo de aprobación todavía, se bloquea antes de abrir ningún caso.
    const responsable = await prisma.trabajador.findUnique({ where: { id: cuerpo.data.workerId }, select: { rol: true, userId: true } })
    if (responsable && requiereSegundaAprobacion(responsable, actorId)) {
      return apiError('Este traslado necesita la aprobación de otro administrador y esa aprobación aún no está disponible. No se cambió nada.', 409, { code: 'SEGUNDA_APROBACION_REQUERIDA' })
    }
    const caso = await new AbrirCasoFiadoNoCobradoUseCase().execute({ pedidoId, usuarioId: actorId })
    const resultado = await executeInternalFiadoTransfer(prisma, actorId, {
      pedidoId, caseId: caso.caso.id, workerId: cuerpo.data.workerId, actorId, authorizerId: actorId,
      reason, key: cuerpo.data.key, version: cuerpo.data.version,
    })
    return apiSuccess({ debtId: resultado.debtId, monto: resultado.amount / 100 })
  } catch (error) {
    if (esConciliacion865Protegida(error)) return apiError(MENSAJE_CONCILIACION_865_PROTEGIDA, 409, { code: CONCILIACION_865_PROTEGIDA })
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
