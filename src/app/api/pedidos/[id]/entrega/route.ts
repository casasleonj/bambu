import { BonoSaldoFavorError } from '@/lib/bono-saldo-favor'
import { createHash } from 'node:crypto'
import { mapReduccionComercialError } from '@/modules/pedidos/presentation/reduccion-comercial-http'
import { generateUUID } from '@/lib/uuid'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { mapRegaloPedidoError } from '@/modules/pedidos/presentation/regalo-pedido-http'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireOwnership } from '@/lib/auth-check'
import { EntregaSchema } from '@/lib/validators'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import { entregarPedidoUseCase } from '@/modules/pedidos'
import { getConfigBool } from '@/lib/config'
import { shouldFireCulminado } from '@/lib/pedido-utils'
import { publishRealtimeEvent } from '@/lib/realtime'
import { notifyEvent } from '@/lib/notifications/notify-event'
import { NotificationEventType } from '@/lib/notifications/event-types'
import { uploadBase64Foto, isBase64Image } from '@/lib/storage'
import { sendPushToUser } from '@/lib/push'
import { numeroVisibleEmbarque } from '@/lib/embarque-numero'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const { id } = await params

  // FIX HIGH (C-SEC-8): REPARTIDOR can only deliver pedidos assigned to their own embarques.
  // Previously: requireAuth() only — any REPARTIDOR could mark any pedido as delivered.
  const user = (authResult as { user?: { id?: string; role?: string } }).user
  // Protección de cola/reanudación ante cambio de sesión a mitad de envío.
  const ownerId = request.headers?.get('X-Bambu-Owner-Id')
  if ((ownerId && ownerId !== user?.id) || (user?.role === 'REPARTIDOR' && request.headers?.get('X-Bambu-Replay') === 'offline' && !ownerId)) return apiError('Inicia sesión como el autor de esta operación pendiente para verificarla.', 403, { code: ownerId ? 'ACTOR_OFFLINE_DISTINTO' : 'AUTOR_OFFLINE_NO_VERIFICADO' })
  try {
    const body = await request.json()
    const parsed = EntregaSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const {
      itemsEntregados,
      cantidadesEsperadas,
      saldoEsperado,
      clienteEsperado,
      reduccionSolicitada,
      pagos,
      embarqueId,
      embarqueEntregaId,
      clienteRetiro,
      fotoEntrega,
      gpsLat,
      gpsLng,
      gpsAccuracy,
      gpsJustificacion,
      entregadoConGps,
      entregadoAt,
      codigoVisita,
      offlineId,
    } = parsed.data

    if (user?.role === 'REPARTIDOR' && user.id) {
      const hasOwnership = await requireOwnership('pedido', id, { id: user.id, role: user.role })
      if (!hasOwnership) {
        // Después de una parcial el pedido se suelta del viaje. Solo se
        // permite devolver el resultado de un replay exacto propio; no una
        // entrega nueva. El caso de uso valida la huella bajo lock.
        const previo = offlineId && embarqueEntregaId && await prisma.embarqueMovimiento.findFirst({
          where: {
            embarqueId: embarqueEntregaId,
            embarque: { trabajador: { userId: user.id } },
            AND: [
              { metadata: { path: ['pedidoId'], equals: id } },
              { metadata: { path: ['eventoEntregaId'], equals: offlineId } },
            ],
          }, select: { id: true },
        })
        const hecho = previo && offlineId ? await prisma.entregaExigible.findUnique({
          where: { pedidoId_eventoId: { pedidoId: id, eventoId: offlineId } }, select: { huella: true },
        }) : null
        if (!hecho?.huella) return apiError('No tiene permisos para entregar este pedido', 403, { code: 'PEDIDO_NO_PERTENECE' })
      }
    }

    // ADR-PAGO-EMBARQUE-CAPTURA-001 §4.3: si el payload trae un `embarqueId`
    // (cobro en la misión), validar que existe y que el actor tiene autoridad
    // sobre él. El `superRefine` del schema ya garantiza que un cobro trae
    // `embarqueId`; acá se valida el valor. ADMIN/ASISTENTE: cualquier embarque
    // válido (auditado). REPARTIDOR: solo el suyo.
    if (embarqueId) {
      const emb = await prisma.embarque.findUnique({
        where: { id: embarqueId },
        select: { id: true, estado: true, trabajador: { select: { userId: true } } },
      })
      if (!emb) return apiError('Embarque de captura no válido', 400)
      // ADR §4.3: NO se valida ABIERTO/EN_RUTA/CERRADO (un sync tardío a un
      // embarque ya cerrado es una discrepancia post-cierre válida). Pero
      // CANCELADO nunca fue una misión real → no puede ser contexto de captura.
      if (emb.estado === 'CANCELADO') {
        return apiError('El embarque de captura está cancelado', 400)
      }
      if (user?.role === 'REPARTIDOR' && emb.trabajador?.userId !== user.id) {
        return apiError('EMBARQUE_NO_PERTENECE: no puede atribuir un cobro a un embarque ajeno', 403, { code: 'EMBARQUE_NO_PERTENECE' })
      }
    }

    // PR-1B (Adenda v1.2 §3.2): contexto físico de la entrega. Mismas reglas de
    // autoridad que el embarque de captura de dinero; un sync tardío a un
    // embarque CERRADO es válido (se registra como evento post-cierre).
    if (embarqueEntregaId) {
      const embFisico = await prisma.embarque.findUnique({
        where: { id: embarqueEntregaId },
        select: { id: true, estado: true, trabajador: { select: { userId: true } } },
      })
      if (!embFisico) return apiError('Embarque de entrega no válido', 400)
      if (embFisico.estado === 'CANCELADO') {
        return apiError('El embarque de entrega está cancelado', 400)
      }
      // El vehículo no puede haber entregado nada de un embarque que aún no salió.
      // Un embarque solo avanza de estado, así que esto no rechaza un sync tardío legítimo.
      if (embFisico.estado === 'ABIERTO') {
        return apiError('ENTREGA_EMBARQUE_ABIERTO: el embarque aún no sale; si el cliente retiró el pedido, regístralo como retiro', 400, { code: 'EMBARQUE_AUN_NO_DESPACHADO' })
      }
      if (user?.role === 'REPARTIDOR' && embFisico.trabajador?.userId !== user.id) {
        return apiError('EMBARQUE_NO_PERTENECE: no puede atribuir una entrega a un embarque ajeno', 403, { code: 'EMBARQUE_NO_PERTENECE' })
      }
    }

    // Rule: requerirGpsParaEntrega
    // If GPS is required, the delivery must include coordinates OR a justification.
    // FIX (hallazgo histórico PR #259): seed y UI usan las claves camelCase
    // `requerirGpsParaEntrega` / `permitirEntregaSinGpsConJustificacion`.
    // Antes esta route leía UPPER_SNAKE, claves que nunca existen en Config,
    // así que el gate quedaba siempre en `false` sin importar la configuración real.
    const requerirGps = await getConfigBool('requerirGpsParaEntrega', false)
    const permitirSinGpsConJustificacion = await getConfigBool('permitirEntregaSinGpsConJustificacion', false)
    // GPS y foto los exige el servidor a quien reparte (REPARTIDOR / trabajador con
    // moto). La oficina (ADMIN/ASISTENTE) no los llena: la app toma el GPS sola y
    // solo lo envía si está en el domicilio. Un retiro del cliente no los necesita.
    const rolActor = user?.role
    const esOficina = rolActor === 'ADMIN' || rolActor === 'ASISTENTE'
    if (reduccionSolicitada && (rolActor !== 'REPARTIDOR' || !cantidadesEsperadas || !offlineId || !embarqueEntregaId || clienteRetiro)) {
      return apiError('La solicitud de reducción requiere una entrega de ruta del repartidor.', 403)
    }
    if (requerirGps && !clienteRetiro && !esOficina) {
      const tieneGps = typeof gpsLat === 'number' && typeof gpsLng === 'number'
      const tieneJustificacion = typeof gpsJustificacion === 'string' && gpsJustificacion.trim().length > 0
      if (!tieneGps && !(permitirSinGpsConJustificacion && tieneJustificacion)) {
        return apiError('La ubicación GPS es obligatoria para registrar la entrega', 400)
      }
    }

    // Rule: REQUIERE_FOTO_ENTREGA
    // Applies to:
    //   - REPARTIDOR
    //   - Any Trabajador with usaMoto=true (look up by userId)
    //   - ADMIN (any admin user) when the toggle is active
    const requiereFoto = await getConfigBool('REQUIERE_FOTO_ENTREGA', false)
    if (requiereFoto && !clienteRetiro && !esOficina) {
      const user = (authResult as { user?: { id?: string; role?: string } }).user
      let requiresForThisUser = false
      if (user?.role === 'REPARTIDOR') {
        requiresForThisUser = true
      } else {
        // Look up the associated Trabajador by userId
        const trabajador = await prisma.trabajador.findFirst({
          where: { userId: user?.id },
          select: { usaMoto: true },
        })
        if (trabajador?.usaMoto) {
          requiresForThisUser = true
        }
      }
      if (requiresForThisUser && !fotoEntrega) {
        return apiError('La foto de entrega es obligatoria para repartidores y trabajadores con moto', 400)
      }
    }

    // FIX F-N7: el dedup check ('si ya está ENTREGADO') se movió al
    // EntregarPedidoUseCase, que corre DENTRO del lock 'PEDIDO'. Antes
    // este check estaba aquí, pero dos requests simultáneos podían
    // ambos pasar el check antes de que cualquiera entrara al lock,
    // causando que el segundo recibiera 400 'TRANSICION_INVALIDA' y
    // gastara trabajo innecesario (upload de foto, validación
    // REQUIERE_FOTO). Ahora el check está dentro del lock → el
    // segundo request ve el estado ENTREGADO y devuelve deduped: true.

    // #429: prueba del comando exacto ANTES de resolver la foto en Storage.
    // Hash versionado: no se interpreta una huella histórica como prueba de
    // identidad completa (actor, GPS, foto, cantidades y cobros).
    const huellaComandoRuta = rolActor === 'REPARTIDOR'
      ? createHash('sha256').update(JSON.stringify({ version: 2, actorId: user?.id, comando: parsed.data })).digest('hex')
      : undefined
    // Evitar sobreescribir evidencia histórica, incluso si dos solicitudes
    // pasan la lectura antes del lock. Cada upload usa ruta única; un replay
    // que ya consta en la base ni siquiera vuelve a subir la imagen.
    let fotoUrl: string | undefined = fotoEntrega
    const fueRegistrada = offlineId && fotoEntrega && isBase64Image(fotoEntrega) && (
      await prisma.entregaExigible.findUnique({ where: { pedidoId_eventoId: { pedidoId:id, eventoId:offlineId } }, select:{id:true} }) ||
      await prisma.pedido.findFirst({ where: { id, entregaOfflineId: offlineId }, select: { id: true } }) ||
      await prisma.embarqueMovimiento.findFirst({ where: { AND: [
        { metadata: { path: ['pedidoId'], equals: id } },
        { metadata: { path: ['eventoEntregaId'], equals: offlineId } },
      ] }, select: { id:true } })
    )
    if (!fueRegistrada && fotoEntrega && isBase64Image(fotoEntrega)) {
      if (rolActor === 'REPARTIDOR') {
        // Preflight sin efectos: no subir evidencia de una misión preparada.
        // El caso de uso vuelve a confirmar bajo candados después del replay.
        const [pedidoActual, captura] = await Promise.all([
          prisma.pedido.findUnique({ where: { id }, select: { embarque: { select: { estado: true } } } }),
          embarqueId ? prisma.embarque.findUnique({ where: { id: embarqueId }, select: { estado: true } }) : null,
        ])
        if (pedidoActual?.embarque?.estado === 'ABIERTO' || captura?.estado === 'ABIERTO')
          return apiError('El embarque aún no sale a ruta; no puedes registrar entregas o cobros.', 409, { code: 'EMBARQUE_AUN_NO_DESPACHADO' })
      }
      const fileName = `entrega/${id}/${generateUUID()}.jpg`
      const uploadedUrl = await uploadBase64Foto(fotoEntrega, fileName)
      if (uploadedUrl) {
        fotoUrl = uploadedUrl
      } else {
        logger.warn({ pedidoId: id }, 'Foto upload failed, persisting base64 as fallback')
      }
    }

    // Build items for delivery
    const entregas = (itemsEntregados || []).map(ie => ({
      producto: ie.producto as import('@/shared/domain').ProductCode,
      cantidad: ie.cantidad,
      cantidadRegalo: ie.cantidadRegalo,
    }))

    // Build payments
    const pagosInput = (pagos || []).map((p: { metodo: string; monto: number }) => ({
      metodo: p.metodo as import('@/modules/pedidos/domain/types').MetodoPago,
      monto: p.monto,
    }))

    // Antifraude (#318): quien reparte (REPARTIDOR / trabajador con moto) no crea
    // crédito por su cuenta; la oficina sí puede dejar saldo al marcar la entrega.
    // Si la config oculta los precios al repartidor, el cobro es cosa de la oficina:
    // él no ve montos ni cobra, así que no se le exige deuda aceptada.
    const preciosOcultos = rolActor === 'REPARTIDOR' && await getConfigBool('BLOQUEAR_PRECIOS_REPARTIDOR', false)
    let exigirDeudaAceptada = false
    if (!esOficina && !clienteRetiro) {
      if (rolActor === 'REPARTIDOR') {
        exigirDeudaAceptada = !preciosOcultos
      } else if (user?.id) {
        const trabajador = await prisma.trabajador.findFirst({ where: { userId: user.id }, select: { usaMoto: true } })
        exigirDeudaAceptada = Boolean(trabajador?.usaMoto)
      }
    }

    const result = await entregarPedidoUseCase.execute({
      pedidoId: id,
      actorId: user?.id,
      actorRepartidor: rolActor === 'REPARTIDOR',
      huellaComandoRuta,
      exigirDeudaAceptada,
      itemsEntregados: entregas,
      cantidadesEsperadas,
      saldoEsperado,
      clienteEsperado,
      reduccionSolicitada,
      pagos: pagosInput,
      embarqueId,
      embarqueEntregaId,
      clienteRetiro,
      fotoEntrega: fotoUrl,
      gpsLat,
      gpsLng,
      gpsAccuracy,
      gpsJustificacion,
      entregadoConGps,
      entregadoAt,
      codigoVisita,
      offlineId,
    })

    // Persist a GpsTrack snapshot when coordinates are available and the
    // pedido belongs to an embarque. Use the embarque's trabajadorId as
    // the track owner.
    const embarqueHechoId = embarqueEntregaId ?? result.pedido.embarqueId
    if (!result.deduped && typeof gpsLat === 'number' && typeof gpsLng === 'number' && embarqueHechoId) {
      try {
        const embarque = await prisma.embarque.findUnique({
          where: { id: embarqueHechoId },
          select: { trabajadorId: true },
        })
        if (embarque?.trabajadorId) {
          await prisma.gpsTrack.create({
            data: {
              embarqueId: embarqueHechoId,
              trabajadorId: embarque.trabajadorId,
              lat: gpsLat,
              lng: gpsLng,
              timestamp: new Date(),
              synced: true,
            },
          })
        }
      } catch (gpsError) {
        logger.error(
          { err: gpsError instanceof Error ? gpsError.message : 'Unknown', pedidoId: id },
          'Error creando GpsTrack tras entrega',
        )
      }
    }

    if (!result.deduped) logAudit({
      entidad: 'Pedido',
      registroId: id,
      accion: 'UPDATE',
      datos: {
        accion: 'ENTREGA',
        // Ya existe la consultaEntrega transaccional; este registro es forense, no otro hecho físico.
        resumenEntrega: true,
        estadoEntrega: result.pedido.estadoEntrega,
        estadoPago: result.pedido.estadoPago,
        // Señal para revisión (no bloqueo): quien reparte entregó sin coordenadas y dio un motivo.
        ...(!esOficina && !clienteRetiro && typeof gpsLat !== 'number' && gpsJustificacion
          ? { sinGps: true, gpsJustificacion }
          : {}),
      },
      usuarioId: (authResult as { user?: { id?: string } }).user?.id,
    })

    if (!result.deduped) {
      publishRealtimeEvent('pedido.updated', id).catch(() => {})
      // La parcial suelta el pedido: su misión de captura sigue siendo la
      // autoridad física y debe refrescarse incluso cuando Pedido.embarqueId=null.
      for (const mision of new Set([embarqueHechoId, embarqueId, result.pedido.embarqueId].filter((i): i is string => Boolean(i)))) {
        publishRealtimeEvent('embarque.updated', mision).catch(() => {})
      }
    }
    if (result.embarqueLiberadoId) {
      // Retiro del cliente: el embarque perdió un pedido. Se refresca y, si ya iba en
      // ruta, se avisa al repartidor (mismo criterio que quitar un pedido del embarque).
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
            title: 'Pedido retirado por el cliente',
            body: `El pedido #${result.pedido.numero} fue retirado por el cliente; sale del embarque #${numeroVisibleEmbarque(emb)}.`,
            url: '/repartidor',
            tag: `embarque-ruta-modificado-${result.embarqueLiberadoId}`,
          })
        }
      })()
    }

    // Push notifications: no reenviar en un replay deduped (el pedido ya
    // estaba ENTREGADO antes de esta llamada, ver EntregarPedidoUseCase).
    if (!result.deduped) {
      void (async () => {
        const cliente = await prisma.cliente
          .findUnique({ where: { id: result.pedido.clienteId }, select: { nombre: true } })
          .catch(() => null)

        void notifyEvent(NotificationEventType.PEDIDO_ENTREGADO, {
          title: 'Pedido entregado',
          body: `Pedido #${result.pedido.numero}${cliente ? ` de ${cliente.nombre}` : ''} fue entregado.`,
          url: `/pedidos?openPedido=${result.pedido.id}`,
          tag: `pedido-entregado-${result.pedido.id}`,
        })

        // PEDIDO_CULMINADO combinado: solo dispara si, además de recién
        // entregado, el pedido YA está pagado en su totalidad. Si falta
        // pago, este evento lo dispara pagar-fiado/route.ts más adelante
        // (ver razonamiento anti-doble-disparo en el plan).
        if (shouldFireCulminado(result.pedido.estadoEntrega, result.pedido.estadoPago)) {
          void notifyEvent(NotificationEventType.PEDIDO_CULMINADO, {
            title: 'Pedido culminado',
            body: `Pedido #${result.pedido.numero} fue entregado y pagado en su totalidad.`,
            url: `/pedidos?openPedido=${result.pedido.id}`,
            tag: `pedido-culminado-${result.pedido.id}`,
          })
        }
      })()
    }

    if (rolActor === 'REPARTIDOR') {
      // Un replay de la operación propia puede corresponder a un pedido que hoy
      // ya pertenece a otro trabajador; solo entregar el acuse, no el estado actual.
      const pedido = { id: result.pedido.id, numero: result.pedido.numero }
      return apiSuccess({
        pedido,
        deduped: result.deduped,
        pagosNoAplicados: result.pagosNoAplicados,
        ...(!preciosOcultos && !result.deduped && result.cobroOtrasDeudas
          ? { cobroOtrasDeudas: result.cobroOtrasDeudas } : {}),
      })
    }
    return apiSuccess(result)
  } catch (error) {
    if (error instanceof BonoSaldoFavorError) return apiError(error.message, error.status, { code: error.code })
    const regaloError = mapRegaloPedidoError(error)
    if (regaloError) return apiError(regaloError.message, regaloError.status, { code: regaloError.code })
    if (error instanceof Error && error.message === 'EMBARQUE_AUN_NO_DESPACHADO')
      return apiError('El embarque aún no sale a ruta; no puedes registrar entregas o cobros.', 409, { code: 'EMBARQUE_AUN_NO_DESPACHADO' })
    if (error instanceof Error && error.message === 'EMBARQUE_ENTREGA_INVALIDO')
      return apiError('La misión de entrega ya no está disponible. Actualiza el pedido antes de registrar.', 409, { code: 'EMBARQUE_ENTREGA_INVALIDO' })
    if (error instanceof Error && error.message.startsWith('REDUCCION_RUTA:')) {
      const conocido = mapReduccionComercialError(error.message.slice('REDUCCION_RUTA:'.length))
      if (conocido) return apiError(conocido.message, conocido.status, { code: conocido.code })
    }
    if (error instanceof Error && /^RESERVA_(INVALIDA|OBSOLETA|EXCEDIDA|SIN_UNIDADES)$/.test(error.message))
      return apiError('La entrega supera lo asignado a este embarque o cambió el pedido. Revisa las cantidades.', 409, { code: error.message })
    if (error instanceof Error && error.message === 'ENTREGA_CAMBIO_CONCURRENTE')
      return apiError('Cambió el pedido. Actualiza las cantidades antes de registrar esta entrega.', 409, { code: 'ENTREGA_CAMBIO_CONCURRENTE' })
    if (error instanceof Error && error.message.startsWith('COBRO_CAMBIO_CONCURRENTE:'))
      return apiError('Cambió la cartera del cliente. Actualiza el reparto antes de registrar.', 409, { code: 'COBRO_CAMBIO_CONCURRENTE' })
    if (error instanceof Error && error.message === 'ENTREGA_IDEMPOTENCIA_SIN_EVIDENCIA')
      return apiError('La entrega ya tiene un registro previo, pero no podemos confirmar que este reintento sea idéntico. Revisa el pedido y el cobro antes de continuar.', 409, { code: 'ENTREGA_IDEMPOTENCIA_SIN_EVIDENCIA' })
    if (error instanceof Error && error.message === 'ENTREGA_IDEMPOTENCIA_CONFLICTO')
      return apiError('La referencia de entrega ya se usó con otros datos.', 409)
    if (error instanceof Error && error.message === 'PEDIDO_NOT_FOUND') {
      return apiError('Pedido no encontrado', 404)
    }
    if (error instanceof Error && error.message === 'TRANSICION_INVALIDA') {
      return apiError('Transición de estado no permitida', 400)
    }
    if (error instanceof Error && error.message.includes('excede el saldo del pedido')) {
      return apiError('PAGO_EXCEDE_SALDO: el cobro es mayor que lo que se debe', 422)
    }
    if (error instanceof Error && error.message === 'DEUDOR_REQUERIDO') {
      return apiError(
        'DEUDOR_REQUERIDO: no se puede dejar fiado a un cliente sin nombre. Registra el pago completo o elige un cliente real.',
        422,
        { code: 'DEUDOR_REQUERIDO' },
      )
    }
    if (error instanceof Error && error.message === 'FIADO_NO_AUTORIZADO') {
      return apiError('FIADO_NO_AUTORIZADO: la oficina no autorizó dejar esta deuda. No entregues el pedido; se devuelve al cerrar el embarque.', 422)
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error registrando entrega:')
    return apiError('Error registrando entrega')
  }
}
