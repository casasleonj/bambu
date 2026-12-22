import { NextRequest } from 'next/server'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { dayInBogota } from '@/lib/date-helpers'
import type { ImpactoComisionFila } from '@/lib/anulacion-comision'

/** #1029 HU-05: rastro de una anulación revisada (decisión de comisión, día cerrado y lo que quedó por revisar). */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    const a = await prisma.anulacionComision.findUnique({ where: { pedidoId: id } })
    if (!a) return apiSuccess({ anulacion: null })
    const usuario = a.decididoPorId ? await prisma.user.findUnique({ where: { id: a.decididoPorId }, select: { nombre: true, username: true } }) : null
    const porRevisar = await prisma.comisionPorRevisar.findMany({ where: { pedidoId: id }, select: { monto: true, estado: true, trabajador: { select: { nombre: true } } } })
    const detalle = (a.detalle ?? {}) as { diasCerrados?: string[]; comision?: ImpactoComisionFila[] }
    return apiSuccess({ anulacion: {
      decision: a.decision, motivo: a.motivo, fecha: dayInBogota(a.createdAt),
      por: usuario ? (usuario.nombre || usuario.username) : null,
      diasCerrados: Array.isArray(detalle.diasCerrados) ? detalle.diasCerrados : [],
      comision: Array.isArray(detalle.comision) ? detalle.comision.map(f => ({ nombre: f.nombre, dia: f.dia, comision: f.comision, sobrepago: f.sobrepago })) : [],
      porRevisar: porRevisar.map(p => ({ nombre: p.trabajador.nombre, monto: Number(p.monto), estado: p.estado })),
    } })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error leyendo el rastro de la anulación:')
    return apiError('No se pudo leer el rastro de la anulación', 500)
  }
}
