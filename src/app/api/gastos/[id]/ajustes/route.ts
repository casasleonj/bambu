import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-check'
import { apiError, apiSuccess } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { publishRealtimeEvent } from '@/lib/realtime'
import { gastoParaDTO } from '@/lib/gastos-medios'
import { correccionGastoParaDTO, CorreccionGastoError, leerEstadoCorreccionGasto, registrarCorreccionGasto } from '@/lib/gastos-correcciones'

function fallo(error: unknown) {
  if (error instanceof CorreccionGastoError) return apiError(error.message, error.status, { code: error.code })
  if (error instanceof z.ZodError) return apiError('Revisa importe, motivo, evidencia y confirmación del registro original.', 400)
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return apiError('Esta solicitud ya fue procesada. Consulta el historial antes de reintentar.', 409, { code: 'GASTO_AJUSTE_CONFLICTO' })
  logger.error({ err: error instanceof Error ? error.name : 'Unknown' }, 'Error en corrección de gasto cerrado')
  return apiError('No fue posible confirmar la operación. Conserva los datos y reintenta la misma solicitud.', 500)
}
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(['ADMIN', 'CONTADOR'])
  if (auth instanceof Response) return auth
  const page = Number(request.nextUrl.searchParams.get('page') ?? '1')
  if (!Number.isSafeInteger(page) || page < 1 || page > 100_000) return apiError('Página inválida.', 400)
  try {
    const { id } = await params
    const result = await prisma.$transaction(async tx => {
      const lector = auth.user.id ? await tx.user.findUnique({ where: { id: auth.user.id }, select: { rol: true, activo: true } }) : null
      if (!lector?.activo || !['ADMIN', 'CONTADOR'].includes(lector.rol)) throw new CorreccionGastoError('GASTO_AJUSTE_SIN_PERMISO', 'No tienes permiso vigente para consultar este historial.', 403)
      const estado = await leerEstadoCorreccionGasto(tx, id)
      const [historial, total] = await Promise.all([
        tx.correccionGasto.findMany({ where: { gastoId: id }, orderBy: { revision: 'desc' }, skip: (page - 1) * 20, take: 20,
          include: { autorizadoPor: { select: { nombre: true, username: true } } } }),
        tx.correccionGasto.count({ where: { gastoId: id } }),
      ])
      return { original: gastoParaDTO(estado.gasto), vigente: estado.vigente, evidenciaCierre: estado.evidenciaCierre,
        diaCerrado: Boolean(estado.cierre), puedeAjustar: lector.rol === 'ADMIN' && Boolean(estado.cierre) && estado.origenVerificable && estado.originalCompatible,
        origenVerificable: estado.origenVerificable, originalCompatible: estado.originalCompatible,
        historial: historial.map(correccionGastoParaDTO), total, page, totalPages: Math.max(1, Math.ceil(total / 20)) }
    }, { isolationLevel: 'RepeatableRead' })
    return apiSuccess(result)
  } catch (error) { return fallo(error) }
}
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole('ADMIN')
  if (auth instanceof Response) return auth
  let raw: unknown
  try { raw = await request.json() } catch { return apiError('La solicitud debe contener un JSON válido.', 400) }
  try {
    const { id } = await params
    if (!auth.user.id) return apiError('Sesión no válida.', 401)
    const result = await registrarCorreccionGasto(prisma, id, raw, auth.user.id)
    if (!result.deduped) publishRealtimeEvent('gasto.updated', id).catch(() => {})
    return apiSuccess({ ...result, correccion: correccionGastoParaDTO(result.correccion) }, result.deduped ? 200 : 201)
  } catch (error) { return fallo(error) }
}
