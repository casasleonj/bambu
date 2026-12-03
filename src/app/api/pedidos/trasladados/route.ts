import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { armarTrasladados } from '@/lib/fiados-trasladados'

/**
 * GET /api/pedidos/trasladados — fiados que ya pasaron a un trabajador (#865 F3d).
 * Solo ADMIN/ASISTENTE (quienes ven Fiados). Solo lectura; los más recientes primero.
 */
export async function GET() {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role

  try {
    const filas = await prisma.fiadoTraslado.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        createdAt: true,
        motivo: true,
        monto: true,
        pedido: { select: { id: true, numero: true, fecha: true, total: true, cliente: { select: { nombre: true, apellido: true } } } },
        trabajador: { select: { id: true, nombre: true } },
        deuda: { select: { montoPendiente: true } },
        actor: { select: { nombre: true, apellido: true, username: true } },
        autorizador: { select: { nombre: true, apellido: true, username: true } },
      },
    })
    return apiSuccess({ items: armarTrasladados(filas) })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error leyendo fiados trasladados (#865 F3d)')
    return apiError('No se pudieron cargar los trasladados', 500)
  }
}
