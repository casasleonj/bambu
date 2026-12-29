/**
 * POST /api/embarques/[id]/optimizar-orden
 *
 * Aplica TSP heurístico (NN + 2-opt) a los pedidos del embarque y
 * persiste el orden en `Embarque.ordenVisita` (JSON). El repartidor ve
 * los pedidos en este orden en /repartidor.
 *
 * Auth: REPARTIDOR, ADMIN, ASISTENTE.
 * Idempotente: si ya está optimizado, recalcula.
 *
 * Por qué Haversine (no OSRM): decisión Iter 0 confirmada con el
 * usuario. Suficiente para N≤25 stops por ruta.
 */

import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireOwnership, requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { optimizeEmbarqueOrden } from '@/lib/geo/optimize-ruta'
import { ordenActual } from '@/lib/mi-ruta-servidor'
import { publishRealtimeEvent } from '@/lib/realtime'
import { ROLES } from '@/lib/constants'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { bloquearTrabajadoresRepartoTx } from '@/lib/trabajador-reparto'

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult

  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.REPARTIDOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const session = authResult as { user?: { id?: string; role?: string } }
  const { id } = await params

  const hasAccess = await requireOwnership('embarque', id, {
    id: session.user?.id || '',
    role: session.user?.role || '',
  })
  if (!hasAccess) return apiError('Forbidden', 403)

  try {
    const resultado = await prisma.$transaction(async tx => {
      // La proyección de pedidos y la escritura se hacen bajo el mismo
      // lock de carga que asignación, retiro, despacho y conciliación.
      await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', id)
      const mision = await tx.embarque.findUnique({ where: { id }, select: { trabajadorId: true } })
      if (!mision) return { error: apiError('Embarque no encontrado', 404) }
      await bloquearTrabajadoresRepartoTx(tx, [mision.trabajadorId])
      const propio = session.user?.role === 'REPARTIDOR' ? { trabajador: { userId: session.user.id, activo: true } } : {}
      const embarque = await tx.embarque.findFirst({
        where: { id, trabajadorId: mision.trabajadorId, ...propio },
        select: { id: true, estado: true, trabajadorId: true },
      })
      if (!embarque) return { error: apiError('Forbidden', 403) }
      if (!['ABIERTO', 'EN_RUTA'].includes(embarque.estado)) {
        return { error: apiError('No se puede optimizar un embarque que ya no está activo', 409) }
      }

      const result = await optimizeEmbarqueOrden(id, tx)
      if (result.pedidoIds.length === 0) {
        return { error: apiError(
          `No hay pedidos con coordenadas (${result.sinCoords.length} sin coords). Actualiza las coordenadas de los clientes o negocios.`, 400,
        ) }
      }
      const actualizado = await tx.embarque.updateMany({
        where: { id, trabajadorId: embarque.trabajadorId, estado: embarque.estado, ...propio },
        data: {
          ordenVisita: { ...result, generadoEn: new Date().toISOString() },
          optimizadoEn: new Date(),
        },
      })
      if (!actualizado.count) return { error: apiError('El embarque cambió. Actualiza y vuelve a intentar.', 409) }
      await logAudit({
        entidad: 'Embarque', registroId: id, accion: 'UPDATE', usuarioId: session.user?.id,
        datos: { campo: 'ordenVisita', distanciaKm: result.distanciaKm, iteraciones: result.iteraciones,
          nPedidosOptimizados: result.pedidoIds.length, nSinCoords: result.sinCoords.length },
      }, tx)
      return { result }
    })
    if (resultado.error) return resultado.error
    const result = resultado.result!

    publishRealtimeEvent('embarque.updated', id).catch(() => {})

    return apiSuccess({
      embarqueId: id,
      ...result,
      mensaje: `Ruta optimizada: ${result.pedidoIds.length} pedidos, ${result.distanciaKm.toFixed(1)} km total (${result.iteraciones} iter 2-opt)`,
    })
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : 'Unknown', embarqueId: id },
      'Error optimizando embarque:',
    )
    return apiError('Error al optimizar ruta del embarque', 500)
  }
}

/** GET: devuelve el orden optimizado actual (si existe). */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const { id } = await params

  if (!(await requireOwnership('embarque', id, { id: authResult.user?.id || '', role: authResult.user?.role }))) return apiError('Forbidden', 403)
  const propio = authResult.user?.role === 'REPARTIDOR' ? { trabajador: { userId: authResult.user.id, activo: true } } : {}
  const respuesta = await prisma.$transaction(async tx => {
    const embarque = await tx.embarque.findFirst({
      where: { id, ...propio },
      select: { id: true, ordenVisita: true, optimizadoEn: true, pedidos: { select: { id: true } } },
    })
    if (!embarque) return apiError('Embarque no encontrado', 404)
    return apiSuccess({
      embarqueId: id,
      ordenVisita: authResult.user?.role === 'REPARTIDOR'
        ? ordenActual(embarque.ordenVisita, new Set(embarque.pedidos.map(p => p.id)))
        : embarque.ordenVisita,
      optimizadoEn: embarque.optimizadoEn,
    })
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
  if (authResult.user?.role === 'REPARTIDOR') respuesta.headers.set('Cache-Control', 'private, no-store')
  return respuesta
}
