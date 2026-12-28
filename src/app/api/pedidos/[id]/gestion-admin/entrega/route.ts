import { BonoSaldoFavorError } from '@/lib/bono-saldo-favor'
// TEMPORAL-SIN-EMBARQUE(#472): el administrador registra la entrega de un pedido
// SIN pasar por un embarque (quién repartió, cuándo, cuánto se recibió). Existe
// solo mientras la sección de Embarques no funciona; se apaga con
// `Config.GESTION_ADMIN_SIN_EMBARQUE` y se retira completa (ver docs).
import { NextRequest } from 'next/server'
import { mapRegaloPedidoError } from '@/modules/pedidos/presentation/regalo-pedido-http'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { EntregaOficinaSchema } from '@/lib/validators'
import { formatZodError } from '@/lib/utils'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { gestionAdminSinEmbarqueActiva } from '@/lib/gestion-admin'
import { publishRealtimeEvent } from '@/lib/realtime'
import { notifyEvent } from '@/lib/notifications/notify-event'
import { NotificationEventType } from '@/lib/notifications/event-types'
import { sendPushToUser } from '@/lib/push'
import { shouldFireCulminado } from '@/lib/pedido-utils'
import { startOfDayBogota } from '@/lib/dates'
import { entregarPedidoUseCase } from '@/modules/pedidos'
import { EntregaOficinaError, ESTADO_HTTP_OFICINA } from '@/modules/pedidos/domain/services/entrega-oficina.errors'
import { numeroVisibleEmbarque } from '@/lib/embarque-numero'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  // Solo el administrador: la oficina normal (ASISTENTE) y quien reparte quedan fuera.
  const roleCheck = await requireRole([ROLES.ADMIN], authResult)
  if (roleCheck instanceof Response) return roleCheck

  if (!(await gestionAdminSinEmbarqueActiva())) {
    return apiError(
      'Esta función está desactivada por ahora. Consulta con el administrador del sistema.',
      403,
      { code: 'FUNCION_DESACTIVADA' },
    )
  }

  const { id } = await params
  const actorId = (authResult as { user?: { id?: string } }).user?.id
  if (!actorId) return apiError('Sesión inválida', 401)

  try {
    const parsed = EntregaOficinaSchema.safeParse(await request.json())
    if (!parsed.success) return apiError(formatZodError(parsed.error), 400)
    const d = parsed.data

    const fechaEntrega = d.fechaEntrega ? new Date(d.fechaEntrega) : new Date()
    const unidades = d.itemsEntregados.reduce((s, i) => s + i.cantidad + (i.cantidadRegalo ?? 0), 0)
    if (unidades <= 0) {
      return apiError('Indica cuántas unidades se entregaron.', 422, { code: 'SIN_UNIDADES' })
    }

    const result = await entregarPedidoUseCase.execute({
      pedidoId: id,
      actorId,
      itemsEntregados: d.itemsEntregados.map((i) => ({
        producto: i.producto as import('@/shared/domain').ProductCode,
        cantidad: i.cantidad,
        cantidadRegalo: i.cantidadRegalo,
      })),
      pagos: (d.pagos ?? []).map((p) => ({
        metodo: p.metodo as import('@/modules/pedidos/domain/types').MetodoPago,
        monto: p.monto,
      })),
      offlineId: d.offlineId,
      oficina: {
        repartidorId: d.repartidorId,
        recibioDinero: d.recibioDinero,
        fechaEntrega,
        fechaEntregaGenerada: !d.fechaEntrega,
        // Clientes anteriores elegían solo fecha y enviaban mediodía convencional.
        precisionFecha: d.precisionFecha ?? (d.fechaEntrega ? 'DIA' : 'INSTANTE'),
        nota: d.nota,
        promesaPagoFecha: d.promesaPagoFecha ? startOfDayBogota(d.promesaPagoFecha) : undefined,
      },
    })

    publishRealtimeEvent('pedido.updated', id).catch(() => {})
    // #1203: el cobro pagó también deudas más antiguas del cliente: refrescar y avisar como en «Cobrar fiado».
    if (result.cobroOtrasDeudas) {
      publishRealtimeEvent('pago.created', result.pedido.clienteId).catch(() => {})
      for (const p of result.cobroOtrasDeudas.pagosAplicados) publishRealtimeEvent('pedido.updated', p.pedidoId).catch(() => {})
      for (const p of result.cobroOtrasDeudas.culminados) void notifyEvent(NotificationEventType.PEDIDO_CULMINADO, {
        title: 'Pedido culminado', body: `Pedido #${p.numero} fue entregado y pagado en su totalidad.`,
        url: `/pedidos?openPedido=${p.pedidoId}`, tag: `pedido-culminado-${p.pedidoId}` })
    }
    if (result.embarqueLiberadoId) {
      publishRealtimeEvent('embarque.updated', result.embarqueLiberadoId).catch(() => {})
      void (async () => {
        const emb = await prisma.embarque
          .findUnique({
            where: { id: result.embarqueLiberadoId },
            select: { estado: true, numero: true, numeroDia: true, trabajador: { select: { userId: true } } },
          })
          .catch(() => null)
        const repartidorUserId = emb?.trabajador?.userId
        if (emb?.estado === 'EN_RUTA' && repartidorUserId) {
          void sendPushToUser(repartidorUserId, {
            title: 'Pedido entregado desde la oficina',
            body: `El pedido #${result.pedido.numero} se registró desde la oficina; sale del embarque #${numeroVisibleEmbarque(emb)}.`,
            url: '/repartidor',
            tag: `embarque-ruta-modificado-${result.embarqueLiberadoId}`,
          })
        }
      })()
    }

    if (!result.deduped && result.pedido.estadoEntrega === 'ENTREGADO') {
      void notifyEvent(NotificationEventType.PEDIDO_ENTREGADO, {
        title: 'Pedido entregado',
        body: `Pedido #${result.pedido.numero} fue entregado.`,
        url: `/pedidos?openPedido=${result.pedido.id}`,
        tag: `pedido-entregado-${result.pedido.id}`,
      })
      if (shouldFireCulminado(result.pedido.estadoEntrega, result.pedido.estadoPago)) {
        void notifyEvent(NotificationEventType.PEDIDO_CULMINADO, {
          title: 'Pedido culminado',
          body: `Pedido #${result.pedido.numero} fue entregado y pagado en su totalidad.`,
          url: `/pedidos?openPedido=${result.pedido.id}`,
          tag: `pedido-culminado-${result.pedido.id}`,
        })
      }
    }

    return apiSuccess(result)
  } catch (error) {
    if (error instanceof BonoSaldoFavorError) return apiError(error.message, error.status, { code: error.code })
    const regaloError = mapRegaloPedidoError(error)
    if (regaloError) return apiError(regaloError.message, regaloError.status, { code: regaloError.code })
    if (error instanceof Error && error.message.startsWith('COBRO_CAMBIO_CONCURRENTE:'))
      return apiError('Cambió la cartera del cliente. Actualiza el reparto antes de registrar.', 409, { code: 'COBRO_CAMBIO_CONCURRENTE' })
    if (error instanceof Error && error.message === 'ENTREGA_IDEMPOTENCIA_CONFLICTO') {
      return apiError('Este reintento contiene datos distintos. Actualiza la pantalla y revisa la entrega.', 409, { code: 'ENTREGA_IDEMPOTENCIA_CONFLICTO' })
    }
    if (error instanceof EntregaOficinaError) {
      return apiError(error.message, ESTADO_HTTP_OFICINA[error.codigo], { code: error.codigo })
    }
    if (error instanceof Error && error.message === 'PEDIDO_NOT_FOUND') {
      return apiError('Pedido no encontrado', 404)
    }
    if (error instanceof Error && error.message === 'TRANSICION_INVALIDA') {
      return apiError('Este pedido ya no se puede entregar (está cerrado o cancelado). Actualiza la pantalla.', 409, { code: 'TRANSICION_INVALIDA' })
    }
    if (error instanceof Error && error.message.includes('excede el saldo del pedido')) {
      return apiError('El dinero recibido es mayor que lo que se debe. Revisa el monto.', 422, { code: 'PAGO_EXCEDE_SALDO' })
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown', pedidoId: id }, 'Error en entrega de oficina')
    return apiError('No se pudo registrar la entrega. Intenta de nuevo.', 500)
  }
}
