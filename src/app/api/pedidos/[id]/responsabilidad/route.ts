import { NextRequest } from 'next/server'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { AbrirCasoFiadoNoCobradoUseCase, AbrirCasoFiadoError } from '@/modules/embarques/application/use-cases/AbrirCasoFiadoNoCobradoUseCase'

/**
 * POST /api/pedidos/[id]/responsabilidad — abre el caso «fiado no cobrado» de un pedido entregado con
 * saldo (#1060 F4a). Solo ADMIN/ASISTENTE. No crea deuda ni mueve saldo: el responsable se elige al
 * resolver el caso. Idempotente: repetirlo devuelve el mismo caso (200); la primera vez responde 201.
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role
  const { id } = await params

  try {
    const r = await new AbrirCasoFiadoNoCobradoUseCase().execute({ pedidoId: id, usuarioId: auth.user?.id ?? null })
    return apiSuccess({ caso: r.caso, deduped: r.deduped }, r.deduped ? 200 : 201)
  } catch (error) {
    if (error instanceof AbrirCasoFiadoError) {
      if (error.code === 'PEDIDO_NO_ENCONTRADO') return apiError('Pedido no encontrado', 404, { code: error.code })
      if (error.code === 'PEDIDO_NO_ENTREGADO') return apiError('Solo un pedido entregado puede quedar como fiado no cobrado', 409, { code: error.code })
      return apiError('El pedido no tiene saldo pendiente', 409, { code: error.code })
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error abriendo caso de fiado no cobrado')
    return apiError('Error abriendo el caso de responsabilidad', 500)
  }
}
