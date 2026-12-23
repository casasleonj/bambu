import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { TIPO_ENVASE_RECOGIDO } from '@/modules/embarques/domain/services/botellones.service'
import { leerMetadata } from '@/lib/entrega-fisica-viva'

export interface BotellonEnPlanta {
  pedidoId: string
  numero: number
  cliente: string
  cantidad: number
  recogidoAt: string
  recogidoPor: string | null
  /** Estado de entrega del pedido: un pedido anulado o cancelado deja el botellón del cliente en la planta igual. */
  estadoPedido: string
}

/**
 * GET /api/botellones/en-planta — #353: botellones de clientes recogidos vacíos cuyo pedido aún no se entrega
 * (siguen en la planta). Sale de la lista al entregarse el pedido, que devuelve el mismo botellón lleno.
 */
export async function GET() {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role

  try {
    const recogidas = await prisma.embarqueMovimiento.findMany({
      where: { tipo: 'RETORNO', producto: 'BOTELLON', metadata: { path: ['tipoEnvase'], equals: TIPO_ENVASE_RECOGIDO } },
      select: { cantidad: true, metadata: true, createdAt: true, embarque: { select: { trabajador: { select: { nombre: true } } } } },
      orderBy: { createdAt: 'asc' },
    })
    const porPedido = recogidas.flatMap((r) => {
      const pedidoId = leerMetadata(r.metadata).pedidoId
      return pedidoId ? [{ ...r, pedidoId }] : []
    })
    const pedidos = porPedido.length
      ? await prisma.pedido.findMany({
          where: { id: { in: porPedido.map((r) => r.pedidoId) }, estadoEntrega: { not: 'ENTREGADO' } },
          select: {
            id: true, numero: true, estadoEntrega: true,
            cliente: { select: { nombre: true, apellido: true } },
            negocio: { select: { nombre: true } },
          },
        })
      : []
    const pedidoPorId = new Map(pedidos.map((p) => [p.id, p]))
    const botellones: BotellonEnPlanta[] = porPedido.flatMap((r) => {
      const p = pedidoPorId.get(r.pedidoId)
      if (!p) return []
      const cliente = p.negocio?.nombre ?? [p.cliente.nombre, p.cliente.apellido].filter(Boolean).join(' ')
      return [{
        pedidoId: p.id,
        numero: p.numero,
        cliente,
        cantidad: r.cantidad,
        recogidoAt: r.createdAt.toISOString(),
        recogidoPor: r.embarque?.trabajador?.nombre ?? null,
        estadoPedido: p.estadoEntrega,
      }]
    })
    return apiSuccess({ botellones, total: botellones.reduce((s, b) => s + b.cantidad, 0) })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error listando botellones en la planta')
    return apiError('Error listando botellones en la planta', 500)
  }
}
