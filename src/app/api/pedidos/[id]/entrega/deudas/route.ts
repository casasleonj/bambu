/**
 * #1224: deudas del cliente partidas alrededor del pedido que el repartidor va a entregar, para la hoja «Entregar».
 * Es una lectura: no cambia nada. El repartidor solo puede leer pedidos de sus embarques, y si la empresa le oculta
 * los precios no recibe montos.
 */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireOwnership } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { getConfigBool } from '@/lib/config'
import { leerDeudasRuta } from '@/lib/cobro-ruta-deudas'
import { logger } from '@/lib/logger'

const ROLES = new Set(['REPARTIDOR', 'ADMIN', 'ASISTENTE'])

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const { id } = await params
  const user = (authResult as { user?: { id?: string; role?: string } }).user
  if (!user?.id || !user.role || !ROLES.has(user.role)) return apiError('No tiene permisos', 403)
  if (user.role === 'REPARTIDOR') {
    if (!(await requireOwnership('pedido', id, { id: user.id, role: user.role }))) return apiError('No tiene permisos para este pedido', 403)
    if (await getConfigBool('BLOQUEAR_PRECIOS_REPARTIDOR', false)) return apiSuccess({ deudas: null })
  }
  try {
    const pedido = await prisma.pedido.findFirst({ where: { id, ...(user.role === 'REPARTIDOR' ? { embarque: { trabajador: { userId: user.id, activo: true } } } : {}) }, select: { id: true, clienteId: true, fecha: true, numero: true } })
    if (!pedido) return apiError('Pedido no encontrado', 404)
    const deudas = await leerDeudasRuta([pedido])
    return apiSuccess({ deudas: deudas[pedido.id] ?? null })
  } catch (error) {
    logger.error({ err: error, pedidoId: id }, 'Error leyendo deudas para la entrega en ruta')
    return apiError('No se pudo leer lo que debe el cliente')
  }
}
