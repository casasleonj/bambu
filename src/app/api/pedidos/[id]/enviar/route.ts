import { CompromisoFisicoError, exigirCompromisoFisico, leerCapacidadComprometida } from '@/modules/embarques/domain/services/compromiso-fisico.service'
import { exigirSinBotellonEnPunto, respuestaBotellonEnPunto } from '@/lib/botellon-en-punto'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole, requireOwnership } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import { esEstadoAsignableEmbarque, proyectarCompromisosAsignacion } from '@/lib/embarque-capacidad'
import { getConfigInt } from '@/lib/config'
import { MAX_UNIDADES } from '@/modules/embarques/domain/services/embarque-validation.service'
import { leerResumenFisicoEmbarques } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { proyectarPlanificacionEmbarque } from '@/lib/planificar-embarque'
import { getStockDisponible } from '@/lib/stock'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import { publishRealtimeEvent } from '@/lib/realtime'
import { acquireAdvisoryLockTx } from '@/lib/locks'

const EnviarPedidoSchema = z.object({
  embarqueId: z.string().min(1),
  // Offline-first: dedup si la request se encola y se reintenta
  offlineId: z.string().optional(),
})

// Consultar la capacidad proyectada no modifica asignaciones ni inventario.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const rol = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (rol instanceof Response) return rol
  const user = (auth as { user?: { id?: string; role?: string } }).user
  if (!user?.id) return apiError('No se pudo identificar la sesión.', 403)
  const { id } = await params
  try {
    const maxUnidades = await getConfigInt('MAX_UNIDADES_EMBARQUE', MAX_UNIDADES)
    const resultado = await prisma.$transaction(async tx => {
      const pedido = await tx.pedido.findUnique({ where: { id }, include: { items: true } })
      if (!pedido) return null
      if (pedido.embarqueId || !esEstadoAsignableEmbarque(pedido.estadoEntrega)) return { noAsignable: true as const }
      exigirSinBotellonEnPunto([pedido])
      const embarques = await tx.embarque.findMany({
        where: { estado: { in: ['ABIERTO', 'EN_RUTA'] } },
        select: {
          id: true, numero: true, numeroDia: true, numeroViajeDia: true, estado: true, horaSalida: true,
          trabajador: { select: { nombre: true, capacidadKg: true } },
          ruta: { select: { nombre: true } },
          pedidos: { include: { items: true } },
          _count: { select: { cargas: true } },
        },
        orderBy: [{ horaSalida: 'asc' }, { numero: 'asc' }],
      })
      const [resumenes, bodega] = await Promise.all([
        leerResumenFisicoEmbarques(tx, embarques.map(e => e.id)),
        getStockDisponible(tx),
      ])
      return {
        pedido:{id:pedido.id,numero:pedido.numero,items:pedido.items.map(i=>({id:i.id,producto:i.producto,cantPedido:i.cantPedido,cantEntrega:i.cantEntrega,cantRegaloPedido:i.cantRegaloPedido,cantRegaloEntrega:i.cantRegaloEntrega}))},
        maxUnidades, stockDisponible: bodega?.stock ?? null, tieneStockEstimado: bodega?.tieneEstimado ?? false,
        embarques: embarques.map(({ pedidos, _count, ...e }) => ({
          ...e,
          proyeccion: proyectarPlanificacionEmbarque(pedido, pedidos, resumenes.get(e.id) ?? null, e.estado, _count.cargas, maxUnidades, e.trabajador.capacidadKg),
        })),
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 })
    if (!resultado) return apiError('Pedido no encontrado', 404)
    if ('noAsignable' in resultado) return apiError('Este pedido ya no está disponible para asignarlo.', 409)
    return apiSuccess(resultado)
  } catch (error) {
    const enPunto = respuestaBotellonEnPunto(error)
    if (enPunto) return enPunto
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error consultando planificación')
    return apiError('No se pudo consultar la disponibilidad para planificar.', 500)
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult

  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.REPARTIDOR], authResult)
  if (roleCheck instanceof Response) return roleCheck

  const { id } = await params
  const ownerId = request.headers?.get('X-Bambu-Owner-Id')
  if (ownerId && ownerId !== (authResult as { user?: { id?: string } }).user?.id)
    return apiError('Inicia sesión como el autor de esta asignación pendiente.', 403)

  // FIX HIGH (C-SEC-9): REPARTIDOR can only attach pedidos to their own embarques.
  // Previously: any REPARTIDOR with a valid JWT could attach any pedido to any embarque.
  // We check ownership on the target embarque here (not the pedido, since the pedido
  // may not be assigned yet at this stage — the action is "send to embarque").
  const user = (authResult as { user?: { id?: string; role?: string } }).user
  // (Body hasn't been parsed yet — we'll do the actual ownership check after parsing
  // the embarqueId, below. This is a marker so the check isn't forgotten.)

  try {
    const body = await request.json()
    const parsed = EnviarPedidoSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { embarqueId, offlineId } = parsed.data
    const maxUnidades = await getConfigInt('MAX_UNIDADES_EMBARQUE', MAX_UNIDADES)

    // FIX HIGH (C-SEC-9): REPARTIDOR can only attach pedidos to their own embarques.
    // Previously: any REPARTIDOR with a valid JWT could attach any pedido to any embarque.
    if (user?.role === 'REPARTIDOR' && user.id) {
      const hasOwnership = await requireOwnership('embarque', embarqueId, { id: user.id, role: user.role })
      if (!hasOwnership) {
        return apiError('No tiene permisos para asignar a este embarque', 403)
      }
    }

    // FIX Fase 1: dedup robusto. Antes este check era por estado
    // (embarqueId+EN_RUTA) y se hacía FUERA de la tx con prisma.* global.
    // Dos requests idénticos podían pasar el check antes de que cualquiera
    // entrara a la tx, y el segundo recibía 400 'PEDIDO_YA_ASIGNADO' o
    // 'PEDIDO_NOT_PENDIENTE' en vez de un dedup idempotente.
    //
    // Ahora: el dedup se hace DENTRO de la tx por `envioOfflineId`
    // (campo único, persistente). Si la request ya fue procesada, el
    // server retorna el pedido actual con deduped: true.
    type EnviarResult =
      | { deduped: true; pedidoId: string; embarqueId: string | null; estadoEntrega: string; numero: number }
      | { deduped: false; pedidoId: string; embarqueId: string | null; estadoEntrega: string; numero: number }

    const result: EnviarResult = await prisma.$transaction(async (tx) => {
      // Mismo lock que la asignación en bloque: dos pedidos no consumen el
      // mismo espacio disponible al validar en paralelo (#795).
      await acquireAdvisoryLockTx(tx, 'PEDIDO', id)
      await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', embarqueId)
      const current = await tx.pedido.findUnique({
        where: { id },
        select: {
          id: true,
          embarqueId: true,
          estadoEntrega: true,
          envioOfflineId: true,
          canal: true,
          numero: true,
          // Necesarios para el cálculo de peso
          cPacaAguaPed: true,
          cPacaHieloPed: true,
          cBotellonFabPed: true,
          cBotellonDomPed: true,
          cBolsaAguaPed: true,
          cBolsaHieloPed: true,
          cPacaAguaEnt: true, cPacaHieloEnt: true,
          cBotellonFabEnt: true, cBotellonDomEnt: true,
          cBolsaAguaEnt: true, cBolsaHieloEnt: true,
          items: { select: { producto: true, cantPedido: true, cantEntrega: true, cantRegaloPedido: true, cantRegaloEntrega: true } },
        },
      })
      if (!current) {
        throw new Error('PEDIDO_NOT_FOUND')
      }

      // Dedup DENTRO de la tx
      if (offlineId && current.envioOfflineId === offlineId) {
        return {
          deduped: true as const,
          pedidoId: current.id,
          embarqueId: current.embarqueId,
          estadoEntrega: current.estadoEntrega,
          numero: current.numero,
        }
      }

      if (!esEstadoAsignableEmbarque(current.estadoEntrega)) {
        throw new Error('PEDIDO_NOT_PENDIENTE')
      }
      if (current.embarqueId) {
        throw new Error('PEDIDO_YA_ASIGNADO')
      }
      // #353: el botellón en punto no sale en un embarque.
      exigirSinBotellonEnPunto([current])

      const embarque = await tx.embarque.findUnique({
        where: { id: embarqueId },
        include: { pedidos: { include: { items: true } } },
      })
      if (!embarque) {
        throw new Error('EMBARQUE_NOT_FOUND')
      }
      if (embarque.estado === 'CERRADO' || embarque.estado === 'CANCELADO') {
        throw new Error('EMBARQUE_NOT_OPEN')
      }

      const proyeccion = proyectarCompromisosAsignacion(embarque.pedidos, [current])

      const embarqueData = await tx.trabajador.findUnique({
        where: { id: embarque.trabajadorId },
        select: { capacidadKg: true },
      })

      const capacidadKg = embarqueData?.capacidadKg ?? 0
      if (proyeccion.unidades > maxUnidades) {
        throw new Error('EMBARQUE_UNIDADES_EXCEDIDAS')
      }
      if (!Number.isSafeInteger(capacidadKg) || capacidadKg <= 0 || proyeccion.pesoKg > capacidadKg) {
        throw new Error('EMBARQUE_CAPACIDAD_EXCEDIDA')
      }

      // FIX BAMBU-LOG-003: race entre dos requests concurrentes asignando
      // el MISMO pedido a embarques distintos. El check de arriba
      // (`if (current.embarqueId) throw ...`) lee fuera de un lock de fila
      // — dos transacciones pueden leer `embarqueId: null` antes de que
      // cualquiera comitee, pasar ambos los checks (incluida la capacidad,
      // calculada sobre el mismo snapshot), y el segundo `update` simple
      // sobrescribía silenciosamente el `embarqueId` del primero sin error
      // (mismo patrón de race ya resuelto para `pedidoIds` en bloque en
      // PUT /api/embarques/[id]). Ahora: `updateMany` con guarda
      // `embarqueId: null` — si otra transacción ya asignó el pedido entre
      // el check y este punto, `count` es 0 y se lanza el mismo error
      // 'PEDIDO_YA_ASIGNADO' que ya maneja el catch de abajo.
      const capacidadAntes=await leerCapacidadComprometida(tx,embarqueId)
      const assignResult = await tx.pedido.updateMany({
        where: { id, embarqueId: null },
        data: {
          estado: 'EN_RUTA',
          estadoEntrega: 'EN_RUTA',
          embarqueId,
          // Persistir offlineId para dedup en retries (offline-first)
          ...(offlineId ? { envioOfflineId: offlineId } : {}),
        },
      })

      if (assignResult.count === 0) {
        throw new Error('PEDIDO_YA_ASIGNADO')
      }
      await exigirCompromisoFisico(tx,embarqueId,embarque.estado,capacidadAntes)

      // FIX BAMBU-LOG-009: invalidar el orden de visita optimizado del
      // embarque — agregar un pedido después de optimizar dejaba
      // `ordenVisita` desactualizado (no incluía el pedido nuevo), y la
      // UI seguía mostrando "Ruta optimizada" con una distancia/orden que
      // ya no reflejaba la carga real. Forzar `null` hace que la UI del
      // repartidor muestre explícitamente "sin optimizar" hasta que se
      // vuelva a correr la optimización.
      await tx.embarque.update({
        where: { id: embarqueId },
        data: { ordenVisita: Prisma.DbNull, optimizadoEn: null },
      })

      return {
        deduped: false as const,
        pedidoId: current.id,
        embarqueId,
        estadoEntrega: 'EN_RUTA',
        numero: current.numero,
      }
    })

    // FIX Fase 1: respuesta explícita para el caso deduped
    if (result.deduped) {
      return apiSuccess(
        {
          deduped: true,
          pedido: {
            id: result.pedidoId,
            embarqueId: result.embarqueId,
            estadoEntrega: result.estadoEntrega,
          },
        },
        200,
      )
    }

    logAudit({
      entidad: 'Pedido',
      registroId: result.pedidoId,
      accion: 'UPDATE',
      datos: { numero: result.numero, embarqueId },
      usuarioId: (authResult.user as { id?: string } | undefined)?.id,
    })

    publishRealtimeEvent('pedido.updated', result.pedidoId).catch(() => {})
    publishRealtimeEvent('embarque.updated', embarqueId).catch(() => {})

    return apiSuccess(
      {
        pedido: {
          id: result.pedidoId,
          embarqueId: result.embarqueId,
          estadoEntrega: result.estadoEntrega,
        },
      },
      201,
    )
  } catch (error) {
    if (error instanceof CompromisoFisicoError) return apiError(error.message,409,{code:error.code})
    const enPunto = respuestaBotellonEnPunto(error)
    if (enPunto) return enPunto
    if (error instanceof Error) {
      const messages: Record<string, [string, number]> = {
        PEDIDO_NOT_FOUND: ['Pedido no encontrado', 404],
        PEDIDO_NOT_PENDIENTE: ['El pedido no está en estado pendiente', 400],
        // F6 (INVENTARIO §F6): conflicto de asignación por concurrencia →
        // 409, unificado con PUT /api/embarques/[id] (`PEDIDOS_YA_ASIGNADOS`).
        // El replay offline de sync.ts trata 409 como conflicto-resuelto
        // (drop + conflict++), no como fallo a DLQ.
        PEDIDO_YA_ASIGNADO: ['El pedido ya está asignado a un embarque', 409],
        EMBARQUE_NOT_FOUND: ['Embarque no encontrado', 404],
        EMBARQUE_NOT_OPEN: ['El embarque no está abierto', 400],
        EMBARQUE_CAPACIDAD_EXCEDIDA: ['El embarque excede la capacidad de carga', 400],
        EMBARQUE_UNIDADES_EXCEDIDAS: ['El pedido supera el máximo de unidades configurado. Revisa el límite en Configuración.', 400],
      }
      const [msg, status] = messages[error.message] || ['Error enviando pedido', 500]
      return apiError(msg, status)
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error enviando pedido:')
    return apiError('Error enviando pedido', 500)
  }
}
