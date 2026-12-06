import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { startOfDayBogota } from '@/lib/dates'
import { leerExigibles } from '@/lib/entregas-exigibles-db'
import { renovarPromesa } from '@/lib/fiados/cobro-semanal-d10'

/**
 * POST /api/pedidos/[id]/renovar-promesa — renueva la fecha de promesa de pago de UN fiado (#865, D10).
 * Una sola vez, hasta 7 días después del vencimiento vigente, con motivo. Solo ADMIN/ASISTENTE.
 * No toca dinero: solo mueve `promesaPagoFecha` y deja el registro en el historial (quién, cuándo, de qué fecha a cuál, por qué).
 */
const Cuerpo = z.object({
  nuevaFecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  motivo: z.string().trim().min(3).max(500),
}).strict()

const ESTADOS_CERRADOS = ['PAGADO', 'ANTICIPADO', 'VENCIDO', 'ANULADO']
const ACCION_PROMESA_RENOVADA = 'PROMESA_RENOVADA'

class ErrorRenovacion extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message) }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], auth)
  if (role instanceof Response) return role
  const actorId = auth.user?.id
  if (!actorId) return apiError('No autorizado', 401)
  const { id: pedidoId } = await params

  let json: unknown
  try { json = await request.json() } catch { return apiError('Revisa la nueva fecha y el motivo.', 400, { code: 'SOLICITUD_INVALIDA' }) }
  const cuerpo = Cuerpo.safeParse(json)
  if (!cuerpo.success) return apiError('Revisa la nueva fecha y el motivo.', 400, { code: 'SOLICITUD_INVALIDA' })
  const nuevaFecha = startOfDayBogota(cuerpo.data.nuevaFecha)
  if (Number.isNaN(nuevaFecha.getTime())) return apiError('Revisa la nueva fecha y el motivo.', 400, { code: 'SOLICITUD_INVALIDA' })

  try {
    const resultado = await prisma.$transaction(async (tx) => {
      await acquireAdvisoryLockTx(tx, 'PEDIDO', pedidoId)
      const pedido = await tx.pedido.findUnique({ where: { id: pedidoId },
        select: { id: true, numero: true, promesaPagoFecha: true, estadoPago: true, estadoEntrega: true } })
      if (!pedido) throw new ErrorRenovacion('PEDIDO_NO_ENCONTRADO', 404, 'Pedido no encontrado')
      if (!pedido.promesaPagoFecha || pedido.estadoEntrega !== 'ENTREGADO' || ESTADOS_CERRADOS.includes(pedido.estadoPago)) {
        throw new ErrorRenovacion('SIN_PROMESA_RENOVABLE', 409, 'Este pedido no tiene una promesa de pago que se pueda renovar.')
      }
      const exigible = (await leerExigibles(tx, { id: pedido.id })).get(pedido.id) ?? 0
      if (exigible <= 0) throw new ErrorRenovacion('SIN_PROMESA_RENOVABLE', 409, 'Este pedido ya no tiene saldo exigible.')

      const previas = await tx.historial.count({ where: { entidad: 'Pedido', registroId: pedido.id, accion: ACCION_PROMESA_RENOVADA } })
      const decision = renovarPromesa(pedido.promesaPagoFecha, nuevaFecha, previas, new Date())
      if (!decision.ok) {
        const mensajes = {
          LIMITE_RENOVACIONES: 'La promesa de este pedido ya se renovó una vez. No se puede renovar de nuevo.',
          FECHA_NO_FUTURA: 'La nueva fecha debe ser posterior a hoy.',
          EXCEDE_7_DIAS: 'La nueva fecha no puede pasar de 7 días después del vencimiento de la promesa.',
        } as const
        throw new ErrorRenovacion(decision.motivo, 409, mensajes[decision.motivo])
      }

      await tx.pedido.update({ where: { id: pedido.id }, data: { promesaPagoFecha: decision.nuevoVencimiento } })
      await tx.historial.create({ data: {
        entidad: 'Pedido', registroId: pedido.id, accion: ACCION_PROMESA_RENOVADA, usuarioId: actorId,
        datos: JSON.stringify({ numero: pedido.numero, anterior: pedido.promesaPagoFecha, nueva: decision.nuevoVencimiento, motivo: cuerpo.data.motivo }),
      } })
      return { promesaPagoFecha: decision.nuevoVencimiento }
    })
    return apiSuccess({ promesaPagoFecha: resultado.promesaPagoFecha.toISOString() })
  } catch (error) {
    if (error instanceof ErrorRenovacion) return apiError(error.message, error.status, { code: error.code })
    logger.error({ err: error instanceof Error ? error.message : 'Unknown', pedidoId }, 'Error renovando promesa')
    return apiError('No se pudo renovar. Nada cambió; puedes reintentar.', 500)
  }
}
