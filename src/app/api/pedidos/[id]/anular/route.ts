import { esConciliacion865Protegida, MENSAJE_CONCILIACION_865_PROTEGIDA, CONCILIACION_865_PROTEGIDA } from '@/lib/fiado-conciliacion-guardas-865'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { AnularSchema } from '@/lib/validators'
import { logAudit } from '@/lib/audit'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { anularPedidoUseCase } from '@/modules/pedidos'
import { publishRealtimeEvent } from '@/lib/realtime'
import { AnulacionProtegidaError } from '@/lib/anulacion-comision'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params

  try {
    const body = await request.json()
    const parsed = AnularSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { motivo, offlineId, decisionComision, impactoToken } = parsed.data
    const actorRol = (authResult as { user?: { role?: string } }).user?.role

    // FIX F-N21 (hallazgo 2): el dedup por estado ANULADO se movió
    // al AnularPedidoUseCase (dentro del lock NC). Antes este check
    // estaba aquí, fuera del lock. Dos requests idénticos pasaban
    // el check y el segundo recibía 400 'YA_ANULADO' en vez de
    // 200 idempotente. Ahora el use case retorna { deduped: true }
    // y la route lo propaga al cliente.
    const result = await anularPedidoUseCase.execute({ pedidoId: id, motivo, offlineId, actorId: (authResult as { user?: { id?: string } }).user?.id ?? '', actorRol, decisionComision, impactoToken })

    if (result.deduped) {
      logAudit({
        entidad: 'Pedido',
        registroId: id,
        accion: 'UPDATE',
        datos: { motivo, estado: result.pedido.estadoEntrega, deduped: true },
        usuarioId: (authResult as { user?: { id?: string } }).user?.id,
      }).catch(() => {})
      return apiSuccess(result, 200)
    }

    logAudit({
      entidad: 'Pedido',
      registroId: id,
      accion: 'UPDATE',
      datos: { motivo, estado: result.pedido.estadoEntrega, hijosAnulados: result.hijosAnulados, ...(decisionComision ? { decisionComision } : {}), ...(result.comisionPorRevisar ? { comisionPorRevisar: result.comisionPorRevisar } : {}) },
      usuarioId: (authResult as { user?: { id?: string } }).user?.id,
    })

    publishRealtimeEvent('pedido.updated', id).catch(() => {})
    for (const hijoId of result.hijosIds) {
      publishRealtimeEvent('pedido.updated', hijoId).catch(() => {})
    }

    return apiSuccess(result)
  } catch (error) {
    if (esConciliacion865Protegida(error)) return apiError(MENSAJE_CONCILIACION_865_PROTEGIDA, 409, { code: CONCILIACION_865_PROTEGIDA })
    // #1029 HU-05: día cerrado o comisión afectada: decisión, rol o revisión que faltan. No se anuló nada.
    if (error instanceof AnulacionProtegidaError) {
      return apiError(error.message, error.code === 'REQUIERE_ADMIN' ? 403 : 409, { code: error.code })
    }
    if (error instanceof Error) {
      if (error.message === 'PEDIDO_NOT_FOUND') return apiError('Pedido no encontrado', 404)
      if (error.message === 'YA_ANULADO') return apiError('Pedido ya está anulado', 400)
      if (error.message.startsWith('Solo se pueden anular')) return apiError(error.message, 400)
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error anulando pedido:')
    return apiError('Error anulando pedido')
  }
}
