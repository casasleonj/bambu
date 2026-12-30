import { z } from 'zod'
import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole, requireOwnership } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { formatZodError } from '@/lib/utils'
import { logger } from '@/lib/logger'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { bloquearTrabajadoresRepartoTx } from '@/lib/trabajador-reparto'
import {
  botellonesDelPedido,
  construirMovimientoRecogidaBotellon,
  TIPO_ENVASE_RECOGIDO,
} from '@/modules/embarques/domain/services/botellones.service'
import { validarMovimientoFisico } from '@/modules/embarques/domain/services/ledger-fisico.service'

const BotellonesSchema = z.discriminatedUnion('accion', [
  z.object({
    accion: z.literal('RECOGIDA'),
    cantidad: z.number().int().positive(),
    // #353: el botellón es del cliente; la recogida siempre va sobre su pedido de botellón.
    pedidoId: z.string().min(1, 'Elige el pedido del cliente al que pertenece el botellón'),
    offlineId: z.string().optional(),
  }),
  z.object({
    accion: z.literal('ENTREGA'),
    cantidad: z.number().int().positive().optional(),
    offlineId: z.string().optional(),
  }),
])

const ESTADOS_EMBARQUE_ACTIVOS = ['ABIERTO', 'EN_RUTA']
const ESTADOS_PEDIDO_CERRADOS = ['ENTREGADO', 'CANCELADO', 'ANULADO']

class RecogidaRechazada extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export interface RecogidaDelPedido {
  pedidoId: string
  cantidad: number
  recogidoAt: string
  /** false: el vacío se recogió en un embarque anterior y este embarque lo devuelve lleno. */
  enEsteEmbarque: boolean
}

/**
 * GET /api/embarques/[id]/botellones — recogidas de botellón de los pedidos que hoy están en este embarque,
 * hechas en este o en otro embarque (#353). Con esto la pantalla sabe qué pedido falta recoger y cuál ya está en la
 * planta para devolverlo lleno.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.REPARTIDOR], auth)
  if (role instanceof Response) return role
  const { id } = await params
  const session = auth as { user?: { id?: string; role?: string } }
  const hasAccess = await requireOwnership('embarque', id, { id: session.user?.id || '', role: session.user?.role })
  if (!hasAccess) return apiError('Forbidden', 403)

  try {
    // La pertenencia, el conjunto de pedidos y sus recogidas deben pertenecer
    // a una misma foto de lectura; no cruzar con una reasignación concurrente.
    const respuesta = await prisma.$transaction(async tx => {
      if (session.user?.role === 'REPARTIDOR') {
        const propio = await tx.embarque.findFirst({ where: { id, trabajador: { userId: session.user.id, activo: true } }, select: { id: true } })
        if (!propio) return apiError('Forbidden', 403)
      }
      const pedidos = await tx.pedido.findMany({ where: { embarqueId: id, ...(session.user?.role === 'REPARTIDOR' ? { embarque: { trabajador: { userId: session.user.id, activo: true } } } : {}) }, select: { id: true } })
      if (pedidos.length === 0) return apiSuccess({ recogidas: [] as RecogidaDelPedido[] })
      const movimientos = await tx.embarqueMovimiento.findMany({
        where: {
          tipo: 'RETORNO',
          producto: 'BOTELLON',
          metadata: { path: ['tipoEnvase'], equals: TIPO_ENVASE_RECOGIDO },
          OR: pedidos.map((p) => ({ metadata: { path: ['pedidoId'], equals: p.id } })),
        },
        select: { embarqueId: true, cantidad: true, createdAt: true, metadata: true },
        orderBy: { createdAt: 'asc' },
      })
      const recogidas: RecogidaDelPedido[] = []
      for (const m of movimientos) {
        const meta = m.metadata as { pedidoId?: unknown } | null
        if (typeof meta?.pedidoId !== 'string') continue
        recogidas.push({
          pedidoId: meta.pedidoId,
          cantidad: m.cantidad,
          recogidoAt: m.createdAt.toISOString(),
          enEsteEmbarque: m.embarqueId === id,
        })
      }
      return apiSuccess({ recogidas })
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
    if (session.user?.role === 'REPARTIDOR') respuesta.headers.set('Cache-Control', 'private, no-store')
    return respuesta
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error listando recogidas de botellón')
    return apiError('Error listando recogidas de botellón', 500)
  }
}

/**
 * POST /api/embarques/[id]/botellones — registra la RECOGIDA del botellón vacío de un cliente
 * (contrato §16: recogido ≠ entregado; ADR-BOTELLONES-001).
 *
 * #353: la recogida va sobre el pedido de botellón del cliente, que debe estar en este embarque y abierto;
 * una sola por pedido. La devolución (lleno) es la entrega de ese mismo pedido, así que la entrega suelta
 * (`accion: 'ENTREGA'`) se rechaza: contaba dos veces el mismo botellón.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.REPARTIDOR], auth)
  if (role instanceof Response) return role
  const { id } = await params
  const session = auth as { user?: { id?: string; role?: string } }
  const actorId = session.user?.id
  const ownerId = request.headers.get('X-Bambu-Owner-Id')
  if (!actorId || (ownerId && ownerId !== actorId) || (request.headers.get('X-Bambu-Replay') === 'offline' && !ownerId)) {
    return apiError('Verifica la cuenta autora de la recogida antes de reenviarla.', 403, { code: ownerId ? 'ACTOR_OFFLINE_DISTINTO' : 'AUTOR_OFFLINE_NO_VERIFICADO' })
  }
  const hasAccess = await requireOwnership('embarque', id, { id: actorId, role: session.user?.role })
  if (!hasAccess) return apiError('No tiene acceso a este embarque', 403, { code: 'EMBARQUE_NO_PERTENECE' })

  try {
    const body = await request.json()
    const parsed = BotellonesSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    if (parsed.data.accion === 'ENTREGA') {
      return apiError(
        'En este embarque los botellones entregados se registran al entregar cada pedido.',
        409,
        { code: 'ENTREGA_BOTELLON_POR_PEDIDO' },
      )
    }

    const { cantidad, pedidoId, offlineId } = parsed.data
    const creado = await prisma.$transaction(async (tx) => {
      // Mismo orden de locks que asignación/entrega y cierre: pedido → carga.
      await acquireAdvisoryLockTx(tx, 'PEDIDO', pedidoId)
      await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', id)
      await tx.$queryRaw`SELECT id FROM "Pedido" WHERE id = ${pedidoId} FOR UPDATE`
      const mision = await tx.embarque.findUnique({ where: { id }, select: { trabajadorId: true } })
      if (!mision) throw new RecogidaRechazada(404, 'EMBARQUE_NO_ENCONTRADO', 'Embarque no encontrado')
      await bloquearTrabajadoresRepartoTx(tx, [mision.trabajadorId])
      const [embarque, pedido] = await Promise.all([
        tx.embarque.findUnique({ where: { id }, select: { estado: true, trabajador: { select: { userId: true, activo: true } } } }),
        tx.pedido.findUnique({
          where: { id: pedidoId },
          select: {
            id: true, embarqueId: true, clienteId: true, estadoEntrega: true, recogerBotellon: true,
            cBotellonFabPed: true, cBotellonDomPed: true,
            items: { select: { producto: true, cantPedido: true, cantRegaloPedido: true } },
          },
        }),
      ])
      if (!embarque) throw new RecogidaRechazada(404, 'EMBARQUE_NO_ENCONTRADO', 'Embarque no encontrado')
      if (session.user?.role === 'REPARTIDOR' && (!embarque.trabajador.activo || embarque.trabajador.userId !== session.user.id))
        throw new RecogidaRechazada(403, 'EMBARQUE_NO_PERTENECE', 'No tiene acceso a este embarque')
      // La referencia representa un hecho y autor, no cualquier operación
      // posterior. El replay legítimo puede llegar tras el cierre; no reescribe nada.
      if (offlineId) {
        const existente = await tx.embarqueMovimiento.findUnique({ where: { offlineId } })
        if (existente) {
          const meta = existente.metadata as { tipoEnvase?: unknown; pedidoId?: unknown; actorId?: unknown } | null
          const mismoHecho = existente.embarqueId === id && existente.tipo === 'RETORNO'
            && existente.producto === 'BOTELLON' && existente.cantidad === cantidad
            && meta?.tipoEnvase === TIPO_ENVASE_RECOGIDO && meta.pedidoId === pedidoId
          // Legado sin autor verificable: no atribuirlo a quien tenga la cookie hoy.
          if (!mismoHecho || (session.user?.role === 'REPARTIDOR' && meta?.actorId !== actorId)
            || (meta?.actorId != null && meta.actorId !== actorId)) {
            throw new RecogidaRechazada(409, 'REFERENCIA_MOVIMIENTO_DISTINTA', 'Esta referencia corresponde a otra operación. Revisa la recogida antes de reintentar.')
          }
          return { movimiento: existente, deduped: true as const }
        }
      }
      if (session.user?.role === 'REPARTIDOR' && embarque.estado === 'ABIERTO') {
        throw new RecogidaRechazada(409, 'EMBARQUE_AUN_NO_DESPACHADO', 'El embarque aún no sale a ruta; no puedes registrar recogidas.')
      }
      if (!ESTADOS_EMBARQUE_ACTIVOS.includes(embarque.estado) || (session.user?.role === 'REPARTIDOR' && embarque.estado !== 'EN_RUTA')) {
        throw new RecogidaRechazada(409, 'EMBARQUE_NO_ACTIVO', 'Este embarque ya no está activo. La recogida no se registró.')
      }
      if (!pedido || pedido.embarqueId !== id) {
        throw new RecogidaRechazada(409, 'PEDIDO_FUERA_DEL_EMBARQUE', 'Ese pedido no está en este embarque. Pide a la oficina que lo asigne.')
      }
      const delPedido = botellonesDelPedido(pedido)
      if (delPedido <= 0 || ESTADOS_PEDIDO_CERRADOS.includes(pedido.estadoEntrega)) {
        throw new RecogidaRechazada(409, 'PEDIDO_SIN_BOTELLON_PENDIENTE', 'Ese cliente no tiene un pedido de botellón pendiente. Pide a la oficina que lo cree.')
      }
      if (!pedido.recogerBotellon) {
        throw new RecogidaRechazada(409, 'PEDIDO_SIN_RECOGIDA', 'Este pedido no tiene recogida: el botellón ya está en la planta y solo se entrega.')
      }
      if (cantidad > delPedido) {
        throw new RecogidaRechazada(400, 'CANTIDAD_MAYOR_AL_PEDIDO', `El pedido es de ${delPedido} botellón(es); no se pueden recoger más.`)
      }
      const previa = await tx.embarqueMovimiento.findFirst({
        where: { tipo: 'RETORNO', producto: 'BOTELLON', metadata: { path: ['pedidoId'], equals: pedidoId } },
        select: { id: true },
      })
      if (previa) throw new RecogidaRechazada(409, 'RECOGIDA_YA_REGISTRADA', 'Ese pedido ya tiene su botellón recogido. No se registró otra vez.')

      const movimiento = construirMovimientoRecogidaBotellon({ cantidad, pedidoId, clienteId: pedido.clienteId })
      const errores = validarMovimientoFisico(movimiento)
      if (errores.length > 0) throw new RecogidaRechazada(400, 'MOVIMIENTO_INVALIDO', errores.join('; '))

      const movimientoCreado = await tx.embarqueMovimiento.create({
        data: {
          embarqueId: id,
          tipo: movimiento.tipo,
          producto: movimiento.producto,
          cantidad: movimiento.cantidad,
          origen: movimiento.origen ?? null,
          destino: movimiento.destino ?? null,
          metadata: { ...(movimiento.metadata ?? {}), actorId } as unknown as Prisma.InputJsonValue,
          offlineId: offlineId ?? null,
        },
      })
      return { movimiento: movimientoCreado, deduped: false as const }
    })

    const movimiento = session.user?.role === 'REPARTIDOR' ? { id: creado.movimiento.id } : creado.movimiento
    return apiSuccess({ movimiento, ...(creado.deduped ? { deduped: true } : {}) }, creado.deduped ? 200 : 201)
  } catch (error) {
    if (error instanceof RecogidaRechazada) return apiError(error.message, error.status, { code: error.code })
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return apiError('Esta referencia ya se usó para otro registro. Verifica antes de reintentar.', 409, { code: 'REFERENCIA_DUPLICADA' })
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error registrando botellones')
    return apiError('Error registrando botellones', 500)
  }
}
