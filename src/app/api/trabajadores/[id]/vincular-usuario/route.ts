import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { prisma } from '@/lib/prisma'
import { apiError, apiSuccess } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { VinculoTrabajadorError, vincularUsuarioTrabajador } from '@/lib/vinculo-usuario-trabajador'

const schema = z.object({ usuarioId: z.string().min(1).max(128) }).strict()

/** Mismo contrato que alta/edición de Usuarios; no cambia cargo, tarifa ni estado. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN')
  if (roleCheck instanceof Response) return roleCheck
  const { id: trabajadorId } = await params
  const actorId = (authResult.user as { id: string }).id
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return apiError('Selecciona un usuario válido.', 400)
  try {
    const resultado = await prisma.$transaction(tx => vincularUsuarioTrabajador(tx, {
      usuarioId: parsed.data.usuarioId, trabajadorId, actorId,
    }))
    return apiSuccess(resultado)
  } catch (error) {
    if (error instanceof VinculoTrabajadorError) return apiError(error.message, error.status, { code: error.code })
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return apiError('El vínculo cambió. Actualiza la lista y vuelve a intentar.', 409, { code: 'VINCULO_CONFLICTO' })
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error vinculando trabajador y usuario')
    return apiError('No se pudo vincular el trabajador.')
  }
}
