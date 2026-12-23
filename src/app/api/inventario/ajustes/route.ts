import { z } from 'zod'
import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { prisma } from '@/lib/prisma'
import { apiSuccess, apiError } from '@/lib/api-response'
import { formatZodError } from '@/lib/utils'
import { logger } from '@/lib/logger'
import { AjusteInventarioError, registrarAjusteInventario } from '@/lib/ajuste-inventario-registrar'

const AjusteSchema = z.object({
  casoId: z.string().min(1),
  cantidad: z.number().int().refine((n) => n !== 0 && Math.abs(n) <= 100_000, 'La cantidad no puede ser 0'),
  motivo: z.string().trim().min(1, 'Escribe el motivo').max(500),
  corrigeAId: z.string().min(1).optional(),
  offlineId: z.string().min(1).max(64).optional(),
}).strict()

const MENSAJES: Record<AjusteInventarioError['code'], [string, number]> = {
  CASO_NO_ENCONTRADO: ['Ese caso no es de inventario o no existe.', 404],
  CASO_SIN_DATOS: ['Ese caso es anterior a las correcciones de inventario: solo se puede marcar revisado.', 422],
  CASO_YA_REVISADO: ['Ese caso ya se revisó. Si el ajuste quedó mal, un administrador lo corrige con una línea nueva.', 409],
  CASO_SIN_REVISAR: ['Ese caso aún no se ha revisado.', 409],
  AJUSTE_A_CORREGIR_INVALIDO: ['El ajuste a corregir no es de este caso.', 400],
  SIN_DIA_ABIERTO: ['No hay un día sin cerrar donde poner el ajuste.', 409],
}

/** GET /api/inventario/ajustes?casoId= — líneas de ajuste de un caso (#1029 HU-03-B). */
export async function GET(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role
  const casoId = request.nextUrl.searchParams.get('casoId')
  if (!casoId) return apiError('Falta el caso', 400)
  const ajustes = await prisma.ajusteInventario.findMany({
    where: { casoId }, orderBy: { createdAt: 'asc' },
    select: { id: true, dia: true, producto: true, cantidad: true, motivo: true, corrigeAId: true, creadoPorId: true, createdAt: true },
  })
  return apiSuccess({ ajustes, total: ajustes.reduce((t, a) => t + a.cantidad, 0) })
}

/**
 * POST /api/inventario/ajustes — corrige el inventario al revisar un caso del cierre (#1029 HU-03-B). La primera
 * corrección marca el caso revisado (una sola vez); corregir un ajuste ya hecho es solo de un administrador.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role
  const user = auth.user as { id?: string; role?: string } | undefined
  const usuarioId = user?.id
  if (!usuarioId) return apiError('Sesión inválida', 401)

  let body: unknown
  try { body = await request.json() } catch { return apiError('Cuerpo inválido', 400) }
  const parsed = AjusteSchema.safeParse(body)
  if (!parsed.success) return apiError(formatZodError(parsed.error), 400)
  if (parsed.data.corrigeAId && user?.role !== ROLES.ADMIN) {
    return apiError('Solo un administrador corrige un ajuste ya hecho', 403)
  }

  try {
    const usuario = await prisma.user.findUnique({ where: { id: usuarioId }, select: { nombre: true, username: true } })
    const resultado = await prisma.$transaction(
      (tx) => registrarAjusteInventario(tx, {
        ...parsed.data, usuarioId, usuarioNombre: usuario?.nombre ?? usuario?.username ?? 'administrador',
      }),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15000 },
    )
    return apiSuccess(resultado, resultado.deduped ? 200 : 201)
  } catch (error) {
    if (error instanceof AjusteInventarioError) {
      const [mensaje, status] = MENSAJES[error.code]
      return apiError(mensaje, status, { code: error.code })
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
      return apiError('Otra persona cambió este caso al mismo tiempo. Recarga e intenta de nuevo.', 409, { code: 'CONFLICTO' })
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error registrando ajuste de inventario')
    return apiError('No se pudo registrar el ajuste', 500)
  }
}
