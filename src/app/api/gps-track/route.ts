import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { GpsTrackCreateSchema } from '@/lib/validators'
import { formatZodError } from '@/lib/utils'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { bloquearTrabajadoresRepartoTx } from '@/lib/trabajador-reparto'

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult

  const roleResult = await requireRole([ROLES.REPARTIDOR, ROLES.ADMIN], authResult)
  if (roleResult instanceof Response) return roleResult

  const user = (authResult as { user?: { id?: string; role?: string } }).user

  const ownerId = request.headers.get('X-Bambu-Owner-Id')
  if (!user?.id || (ownerId && ownerId !== user.id) || (request.headers.get('X-Bambu-Replay') === 'offline' && !ownerId))
    return apiError('Verifica la cuenta autora antes de reenviar esta ubicación.', 403)

  try {
    const body = await request.json()
    const parsed = GpsTrackCreateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { embarqueId, lat, lng, accuracy, timestamp, offlineId } = parsed.data

    // La evidencia original se conserva; la referencia no es un permiso
    // para consultar otro track o cambiar coordenadas/fecha a posteriori.
    const huella = createHash('sha256').update(JSON.stringify({
      actorId: user.id, embarqueId, lat, lng, accuracy: accuracy ?? null, timestamp: timestamp ?? null, offlineId: offlineId ?? null,
    })).digest('hex')
    const resultado = await prisma.$transaction(async tx => {
      await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', embarqueId)
      const mision = await tx.embarque.findUnique({ where: { id: embarqueId }, select: { trabajadorId: true } })
      if (!mision) return { error: apiError('Embarque no encontrado', 404) }
      await bloquearTrabajadoresRepartoTx(tx, [mision.trabajadorId])
      const embarque = await tx.embarque.findFirst({
        where: { id: embarqueId, trabajadorId: mision.trabajadorId },
        select: { id: true, estado: true, trabajadorId: true, trabajador: { select: { userId: true, activo: true } } },
      })
      if (!embarque) return { error: apiError('Embarque no encontrado', 404) }
      if (user.role === ROLES.REPARTIDOR && (!embarque.trabajador.activo || embarque.trabajador.userId !== user.id))
        return { error: apiError('No tiene permisos para registrar GPS en este embarque', 403) }

      if (offlineId) {
        const existente = await tx.gpsTrack.findUnique({ where: { offlineId } })
        if (existente) {
          const registro = await tx.historial.findFirst({ where: { entidad: 'GpsTrack', registroId: existente.id, accion: 'CREATE', usuarioId: user.id }, select: { datos: true } })
          let huellaAnterior: unknown
          try { huellaAnterior = registro ? JSON.parse(registro.datos).huella : null } catch { huellaAnterior = null }
          if (existente.embarqueId !== embarqueId || existente.trabajadorId !== embarque.trabajadorId || huellaAnterior !== huella)
            return { error: apiError('Esta referencia corresponde a otra operación o no tiene autor verificable. Revisa la ubicación antes de reintentar.', 409) }
          return { track: existente, deduped: true as const }
        }
      }

      // Un reintento auténtico tras cerrar no cambia nada; GPS nuevo solo
      // durante el viaje. No se activa seguimiento continuo.
      if (embarque.estado !== 'EN_RUTA') return { error: apiError('Este embarque no está en ruta. No se registró una ubicación nueva.', 409) }
      const track = await tx.gpsTrack.create({
        data: { embarqueId, trabajadorId: embarque.trabajadorId, lat, lng,
          accuracy: accuracy ?? null, timestamp: timestamp ? new Date(timestamp) : new Date(),
          synced: true, offlineId: offlineId ?? null },
      })
      await logAudit({ entidad: 'GpsTrack', registroId: track.id, accion: 'CREATE',
        datos: { embarqueId, lat, lng, accuracy, offlineId, huella }, usuarioId: user.id,
      }, tx)
      return { track, deduped: false as const }
    })
    if (resultado.error) return resultado.error
    const track = user.role === ROLES.REPARTIDOR ? { id: resultado.track!.id } : resultado.track!
    return apiSuccess({ track, ...(resultado.deduped ? { deduped: true } : {}) }, resultado.deduped ? 200 : 201)
  } catch (error) {
    if (error instanceof SyntaxError) {
      return apiError('Body JSON inválido', 400)
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      return apiError('La referencia ya está registrada. Verifica la misma ubicación antes de reintentar.', 409)
    logger.error(
      { err: error instanceof Error ? error.message : 'Unknown', userId: user?.id },
      'Error creando GpsTrack',
    )
    return apiError('Error registrando ubicación GPS')
  }
}
