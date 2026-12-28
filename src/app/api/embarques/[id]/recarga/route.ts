import { TrabajadorNoAptoRepartoError } from '@/lib/trabajador-reparto'
import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiError, apiSuccess } from '@/lib/api-response'
import { getConfigInt } from '@/lib/config'
import { logger } from '@/lib/logger'
import { publishRealtimeEvent } from '@/lib/realtime'
import { emptyStock } from '@/lib/embarque-capacidad'
import { MAX_UNIDADES } from '@/modules/embarques/domain/services/embarque-validation.service'
import { PRODUCT_CODES } from '@/modules/embarques/domain/value-objects/Carga'
import { CompromisoFisicoError } from '@/modules/embarques/domain/services/compromiso-fisico.service'
import { RegistrarRecargaEmbarqueUseCase, RecargaEmbarqueError } from '@/modules/embarques/application/use-cases/RegistrarRecargaEmbarqueUseCase'

const RecargaSchema = z.object({
  mercanciaCargada: z.literal(true),
  offlineId: z.string().trim().min(1).max(150),
  tipoRegistro: z.enum(['RECARGA_FISICA', 'CARGA_OMITIDA']).optional(),
  motivoRegistro: z.string().trim().min(3).max(250).optional(),
  carga: z.array(z.object({ producto: z.enum(PRODUCT_CODES), cantidad: z.number().int().positive().max(10000) })).min(1).max(PRODUCT_CODES.length),
}).refine(({ carga }) => new Set(carga.map(p => p.producto)).size === carga.length, 'No repitas productos en la recarga.')
  .refine(d => d.tipoRegistro === 'CARGA_OMITIDA' ? !!d.motivoRegistro : !d.motivoRegistro, 'Indica el motivo de la mercancía omitida.')

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  // Decisión PO #452: autoriza ADMIN; solicitar no equivale a registrar mercancía.
  const role = await requireRole([ROLES.ADMIN], auth)
  if (role instanceof Response) return role
  // Protección de cola/reanudación ante cambio de sesión a mitad de envío.
  const ownerId = request.headers?.get('X-Bambu-Owner-Id')
  if (ownerId && ownerId !== auth.user?.id) return apiError('Inicia sesión como el autor de esta operación pendiente para verificarla.', 403)
  const { id } = await params
  try {
    const parsed = RecargaSchema.safeParse(await request.json())
    if (!parsed.success) return apiError('Confirma que la mercancía ya fue cargada, revisa las cantidades e indica el motivo si faltaba registrarla.', 400)
    const carga = emptyStock()
    for (const p of parsed.data.carga) carga[p.producto] = p.cantidad
    const resultado = await new RegistrarRecargaEmbarqueUseCase().execute({ embarqueId: id, carga, actorId: auth.user?.id ?? '',
      offlineId: parsed.data.offlineId, tipoRegistro: parsed.data.tipoRegistro, motivoRegistro: parsed.data.motivoRegistro, maxUnidades: await getConfigInt('MAX_UNIDADES_EMBARQUE', MAX_UNIDADES) })
    if (!resultado.deduped) publishRealtimeEvent('embarque.updated', id).catch(() => {})
    return apiSuccess(resultado, resultado.deduped ? 200 : 201)
  } catch (error) {
    if (error instanceof TrabajadorNoAptoRepartoError) return apiError(error.message, 409, { code: error.code })
    if (error instanceof CompromisoFisicoError) return apiError(error.message, 409, { code: error.code })
    if (error instanceof RecargaEmbarqueError) return apiError(error.message, error.code === 'EMBARQUE_NO_ENCONTRADO' ? 404 : 409, { code: error.code })
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error registrando recarga')
    return apiError('Error registrando recarga', 500)
  }
}
