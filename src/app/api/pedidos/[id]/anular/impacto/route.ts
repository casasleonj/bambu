import { pedidosConConciliacion865 } from '@/lib/fiado-conciliacion-guardas-865'
import { NextRequest } from 'next/server'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { evaluarAnulacion } from '@/lib/anulacion-comision'

/**
 * #1029 HU-05: vista previa de lo que afecta anular un pedido (días cerrados y comisión de repartidor).
 * Solo lee. La anulación vuelve a calcular lo mismo dentro de su transacción y compara la huella (`token`).
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    const pedido = await prisma.pedido.findUnique({ where: { id }, select: { id: true, estadoEntrega: true } })
    if (!pedido) return apiError('Pedido no encontrado', 404)
    const evaluacion = await evaluarAnulacion(prisma, id)
    const rol = (authResult as { user?: { role?: string } }).user?.role
    if (await pedidosConConciliacion865(prisma, evaluacion.pedidoIds)) {
      return apiSuccess({ ...evaluacion, puedeAnular: false,
        motivoBloqueo: 'Este pedido o uno de sus pedidos vinculados tiene una conciliación histórica. Revisa primero la conciliación.' })
    }
    return apiSuccess({ ...evaluacion, puedeAnular: !evaluacion.requiereRevision || rol === ROLES.ADMIN })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error revisando el impacto de anular:')
    return apiError('No se pudo revisar qué afecta esta anulación', 500)
  }
}
