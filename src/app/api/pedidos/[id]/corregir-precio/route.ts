import { PrecioUnitarioSchema } from '@/lib/validators'
import { z } from 'zod'
import { NextRequest } from 'next/server'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { formatZodError } from '@/lib/utils'
import { logger } from '@/lib/logger'
import { usuarioPuedeModificarPrecios, respuestaSinPermisoPrecio } from '@/lib/permiso-precios'
import { SolicitarCorreccionPrecioUseCase } from '@/modules/pedidos/application/use-cases/CorreccionPrecioUseCases'
import { mapCorreccionPrecioError } from '@/modules/pedidos/presentation/correccion-precio-http'

const CorregirPrecioSchema = z.object({
  producto: z.enum(['PACA_AGUA', 'PACA_HIELO', 'BOTELLON', 'BOLSA_AGUA', 'BOLSA_HIELO']),
  precioNuevo: PrecioUnitarioSchema.positive().max(99_999_999),
  motivo: z.string().max(500),
  offlineId: z.string().optional(),
  esperado: z.object({
    embarqueId: z.string().min(1),
    precio: PrecioUnitarioSchema,
    cantidad: z.number().int().positive(),
    total: z.number().nonnegative().finite(),
    totalPagado: z.number().nonnegative().finite(),
  }).optional(),
})

/**
 * POST /api/pedidos/[id]/corregir-precio — corrige el precio de una línea con recálculo
 * (ADR-MONETARIO-002 §1). Solo ADMIN, con motivo obligatorio y rastro (#616): se aplica en el acto.
 * Las solicitudes PENDIENTE que dejó un ASISTENTE antes se resuelven en PATCH /api/pedidos/correcciones-precio/[id].
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN], auth)
  if (role instanceof Response) return role
  // #1057: además del rol ADMIN, hace falta el permiso por usuario (se lee de la base).
  if (!(await usuarioPuedeModificarPrecios(auth.user?.id))) return respuestaSinPermisoPrecio()
  const ownerId = request.headers.get('X-Bambu-Owner-Id')
  if (ownerId && ownerId !== auth.user?.id) return apiError('Inicia sesión como el autor de esta corrección.', 403)
  const { id } = await params

  try {
    const body = await request.json()
    const parsed = CorregirPrecioSchema.safeParse(body)
    if (!parsed.success) return apiError(formatZodError(parsed.error), 400)

    if (parsed.data.esperado && !parsed.data.offlineId?.trim()) return apiError('La referencia de la corrección es obligatoria.', 400)
    const result = await new SolicitarCorreccionPrecioUseCase().execute({
      pedidoId: id,
      producto: parsed.data.producto,
      precioNuevo: parsed.data.precioNuevo,
      motivo: parsed.data.motivo,
      actorId: auth.user?.id ?? '',
      actorRol: auth.user?.role ?? '',
      offlineId: parsed.data.offlineId,
      esperado: parsed.data.esperado,
    })
    return apiSuccess(result, result.deduped ? 200 : 201)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown'
    const conocido = mapCorreccionPrecioError(message)
    if (conocido) return apiError(conocido.message, conocido.status, conocido.code ? { code: conocido.code } : undefined)
    logger.error({ err: message }, 'Error corrigiendo precio')
    return apiError('Error al corregir el precio', 500)
  }
}
