import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { leerExigibles } from '@/lib/entregas-exigibles-db'
import { armarCobroSemanal } from '@/lib/fiados/cobro-semanal-lista'

/**
 * GET /api/pedidos/cobro-semanal — tareas de cobro de fiados vencidos (#1060 D10 fase 4).
 * Solo ADMIN/ASISTENTE. Solo lectura: no cambia ningún saldo.
 */
export async function GET() {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role
  try {
    const filas = await prisma.tareaCobroFiado.findMany({
      where: { estado: { in: ['ABIERTA', 'ESCALADA'] } },
      take: 300,
      select: {
        estado: true, vencimientoRef: true, avisadaAt: true, escaladaAt: true,
        dueno: { select: { nombre: true } },
        pedido: { select: { id: true, numero: true, cliente: { select: { nombre: true, apellido: true } } } },
      },
    })
    const exigibles = await leerExigibles(prisma, { id: { in: filas.map(f => f.pedido.id) } })
    return apiSuccess({ items: armarCobroSemanal(filas, exigibles, new Date()) })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error leyendo el cobro semanal (D10)')
    return apiError('No se pudo cargar el cobro semanal', 500)
  }
}
