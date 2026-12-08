import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { formatZodError } from '@/lib/utils'
import { ROLES } from '@/lib/constants'
import { AutorizacionDescuentoSchema } from '@/lib/validators'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { executeSerializableWithRetry } from '@/lib/serializable'

/**
 * #569: autorización escrita del trabajador para que se le descuente parte de sus pagos a deudas con plan en días.
 * Registrarla (ADMIN/ASISTENTE) reemplaza la vigente: la anterior se marca revocada y queda en el historial. Nunca se edita ni se borra.
 */
const ROLES_REGISTRAN = [ROLES.ADMIN, ROLES.ASISTENTE]

const fila = (a: { id: string; porcentaje: number; referencia: string; createdAt: Date; revocadaAt: Date | null; registradaPor?: { nombre: string | null; username: string } | null }) => ({
  id: a.id, porcentaje: a.porcentaje, referencia: a.referencia, registradaAt: a.createdAt, revocadaAt: a.revocadaAt,
  registradaPor: a.registradaPor ? (a.registradaPor.nombre || a.registradaPor.username) : null,
})

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  const filas = await prisma.autorizacionDescuentoDeuda.findMany({
    where: { trabajadorId: id }, orderBy: { createdAt: 'desc' }, take: 50,
    include: { registradaPor: { select: { nombre: true, username: true } } },
  })
  return apiSuccess({ vigente: filas.find((f) => f.revocadaAt === null) ? fila(filas.find((f) => f.revocadaAt === null)!) : null, historial: filas.map(fila) })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(ROLES_REGISTRAN, authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  const userId = (authResult as { user?: { id?: string } })?.user?.id

  let body: unknown
  try { body = await request.json() } catch { return apiError('Cuerpo inválido', 400) }
  const parsed = AutorizacionDescuentoSchema.safeParse(body)
  if (!parsed.success) return apiError(formatZodError(parsed.error), 400)

  try {
    const creada = await executeSerializableWithRetry(async (tx) => {
      await acquireAdvisoryLockTx(tx, 'DEUDA_TRABAJADOR', id)
      const t = await tx.trabajador.findUnique({ where: { id }, select: { id: true, activo: true } })
      if (!t) throw new Error('TRABAJADOR_NOT_FOUND')
      if (!t.activo) throw new Error('TRABAJADOR_INACTIVO')
      const ahora = new Date()
      await tx.autorizacionDescuentoDeuda.updateMany({ where: { trabajadorId: id, revocadaAt: null }, data: { revocadaAt: ahora, revocadaPorId: userId ?? null } })
      const a = await tx.autorizacionDescuentoDeuda.create({
        data: { trabajadorId: id, porcentaje: parsed.data.porcentaje, referencia: parsed.data.referencia, registradaPorId: userId ?? null },
        include: { registradaPor: { select: { nombre: true, username: true } } },
      })
      await logAudit({ entidad: 'AutorizacionDescuentoDeuda', registroId: a.id, accion: 'CREATE', datos: { trabajadorId: id, porcentaje: a.porcentaje, referencia: a.referencia }, usuarioId: userId }, tx)
      return a
    }, 'trabajadores/autorizacion-descuento.POST')
    return apiSuccess({ autorizacion: fila(creada) }, 201)
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown'
    if (msg === 'TRABAJADOR_NOT_FOUND') return apiError('Trabajador no encontrado', 404)
    if (msg === 'TRABAJADOR_INACTIVO') return apiError('El trabajador está inactivo', 409)
    logger.error({ err: msg }, 'Error registrando autorización de descuento:')
    return apiError('No se pudo guardar la autorización. Nada cambió; puedes reintentar.', 500)
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(ROLES_REGISTRAN, authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  const userId = (authResult as { user?: { id?: string } })?.user?.id
  try {
    const n = await executeSerializableWithRetry(async (tx) => {
      await acquireAdvisoryLockTx(tx, 'DEUDA_TRABAJADOR', id)
      const r = await tx.autorizacionDescuentoDeuda.updateMany({ where: { trabajadorId: id, revocadaAt: null }, data: { revocadaAt: new Date(), revocadaPorId: userId ?? null } })
      if (r.count > 0) await logAudit({ entidad: 'AutorizacionDescuentoDeuda', registroId: id, accion: 'UPDATE', datos: { trabajadorId: id, accion: 'REVOCAR' }, usuarioId: userId }, tx)
      return r.count
    }, 'trabajadores/autorizacion-descuento.DELETE')
    if (n === 0) return apiError('No hay autorización vigente que revocar', 404)
    return apiSuccess({ revocada: true })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error revocando autorización de descuento:')
    return apiError('No se pudo revocar. Nada cambió; puedes reintentar.', 500)
  }
}
