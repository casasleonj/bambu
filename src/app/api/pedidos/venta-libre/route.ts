import { BonoSaldoFavorError, consumirBonoDeSaldoFavor, montoBonoDePagos, idConsumoBonoPago, OPERACION_CONSUMO_BONO } from '@/lib/bono-saldo-favor'
import { createHash } from 'node:crypto'
import { aplicarEscasezExacta, deficitExtra } from '@/modules/embarques/domain/services/escasez-ruta.service'
import { todayStringBogota, startOfDayBogota } from '@/lib/dates'
import { CompromisoFisicoError, prepararAumentoCompromiso, exigirCompromisoFisico } from '@/modules/embarques/domain/services/compromiso-fisico.service'
import { respuestaErrorCliente } from '@/lib/clientes-error'
import { importeLinea } from '@/shared/domain/unit-price'
import { generateUUID } from '@/lib/uuid'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { VentaLibreSchema } from '@/lib/validators'
import { withAdvisoryLock, acquireAdvisoryLockTx } from '@/lib/locks'
import { getNextNumero } from '@/lib/sequence'
import { resolverPreciosPedido, validarPreciosMinimos, type Canal, type ProductCode } from '@/lib/pricing'
import { PrecioBajoMinimoError } from '@/modules/pedidos/domain/services/precio-minimo.service'
import { exigirPreciosResueltos } from '@/modules/pedidos/domain/services/precio-no-resuelto.service'
import { mapPrecioNoResueltoError } from '@/modules/pedidos/presentation/precio-no-resuelto-http'
import type { MetodoPago } from '@prisma/client'
import { calcularEstadoPago, puedeFiar } from '@/lib/pedido-utils'
import { normalizarPagos } from '@/modules/pedidos/domain/services/pagos-calculator.service'
import { GetFiadoStatusUseCase } from '@/modules/pedidos/application/use-cases/GetFiadoStatusUseCase'
import { PrismaPedidoRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaPedidoRepository'
import { PrismaClienteRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaClienteRepository'
import { buildPedidoLegacyFields } from '@/lib/pedido-legacy'
import { logAudit } from '@/lib/audit'
import { ROLES, CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { ensureConsumidorFinalCanonical, isConsumidorFinalCanonical } from '@/lib/cliente-canonical'
import { logger } from '@/lib/logger'
import { hayPrecioManual, leerPermisoPrecios, respuestaSinPermisoPrecio, marcarPreciosManualesAutorizados } from '@/lib/permiso-precios'
import { uploadBase64Foto, isBase64Image } from '@/lib/storage'
import { getConfigBool, getConfig } from '@/lib/config'
import { publishRealtimeEvent } from '@/lib/realtime'
import { getFacturaEmpresaSnapshot } from '@/lib/factura-empresa'
import { clasificarVentaLibre } from '@/lib/venta-libre-clasificacion'
import { incrementMetric } from '@/lib/metrics'
import { registrarReceivableEntry } from '@/lib/receivable-entry'
import { datosConfirmacionInicial, parseMetodosRequierenConfirmacion } from '@/lib/pago-confirmacion'
import { OrigenPedido, EstadoEntrega } from '@prisma/client'
import { resolverEntrega } from '@/modules/pedidos/domain/services/entrega-suficiencia.service'
import { requiereEntregaSuficiente, ubicacionEntregaValida } from '@/modules/pedidos/domain/services/entrega-politica.service'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { resolverCoordsDeLink } from '@/lib/geo/resolver-coords-de-link'
import { prisma } from '@/lib/prisma'
import { fijarUsuarioDeCambio } from '@/lib/usuario-transaccion'
import { diferenciasReenvioVentaLibre } from '@/lib/venta-libre-reenvio'

// F1 (Autoridad de Crédito, docs/AGUA_BAMBU_F1_DISENO_TECNICO_AUTORIDAD_CREDITO_v1.0.md):
// esta ruta vive fuera del composition root del módulo `pedidos` (usa `tx`
// crudo, no repos inyectados) — se instancia directo en vez de crear una
// fábrica solo por estética de arquitectura (decisión explícita del
// equipo). Los repos Prisma son stateless (tx se pasa por-llamada), así
// que una única instancia a nivel de módulo es segura de reutilizar.
const fiadoAuthority = new GetFiadoStatusUseCase(new PrismaPedidoRepository(), new PrismaClienteRepository())

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.REPARTIDOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  // Protección de cola/reanudación ante cambio de sesión a mitad de envío.
  const ownerId = request.headers?.get('X-Bambu-Owner-Id')
  if ((ownerId && ownerId !== authResult.user?.id) || (authResult.user?.role === ROLES.REPARTIDOR && request.headers?.get('X-Bambu-Replay') === 'offline' && !ownerId)) return apiError('Inicia sesión como el autor de esta operación pendiente para verificarla.', 403, { code: ownerId ? 'ACTOR_OFFLINE_DISTINTO' : 'AUTOR_OFFLINE_NO_VERIFICADO' })

  try {
    const body = await request.json()
    const parsed = VentaLibreSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { clienteId, items, pagos, embarqueId, obs, fotoEntrega, gpsLat, gpsLng, offlineId, excepcionId, pedidoOrigenId, negocioOrigenEsperado, totalEsperado, fechaExtra, horaExtra, reasignacionEscasez } = parsed.data

    // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: "entregar ahora" vs "después". Gate
    // por flag durante el rollout: con el flag OFF, `entregado` se ignora.
    const ventaRutaPosteriorOn = process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR === 'true'
    const entregarAhora = (!ventaRutaPosteriorOn && !pedidoOrigenId) || parsed.data.entregado !== false
    // Los comandos actuales de ruta capturan ambos instantes antes de salir a la red.
    // Vinculamos también la venta libre normal al cuerpo y actor originales.
    // Las ventas legadas sin esa evidencia conservan el contrato histórico #1246.
    const huellaVentaRuta = (pedidoOrigenId || (parsed.data.occurredAt && parsed.data.capturedAt)) ? createHash('sha256').update(JSON.stringify({ actorId: authResult.user?.id, comando: parsed.data })).digest('hex') : null
    if (pedidoOrigenId && !offlineId.trim()) return apiError('La referencia de la venta adicional es obligatoria.', 400)
    if (reasignacionEscasez && (!pedidoOrigenId || !entregarAhora || reasignacionEscasez.candidatoId === pedidoOrigenId)) return apiError('La reasignación requiere un pedido adicional en ruta.', 400)
    if ((fechaExtra || horaExtra) && (!pedidoOrigenId || entregarAhora || !fechaExtra ||
        Number.isNaN(startOfDayBogota(fechaExtra).getTime()) || startOfDayBogota(fechaExtra).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) !== fechaExtra))
      return apiError('La fecha acordada de la entrega adicional no es válida.', 400)
    // Guard autoritativo de foto: el schema la salta si `entregado === false`,
    // pero con el flag OFF ese `false` se ignora → la foto vuelve a ser obligatoria.
    if (entregarAhora && (!fotoEntrega || fotoEntrega.length === 0)) {
      return apiError('Foto de entrega obligatoria', 400)
    }

    // Destino de la ENTREGA POSTERIOR (`entregado:false`). Una venta ya
    // entregada físicamente no necesita un destino futuro, así que estos campos
    // solo cuentan cuando queda mercancía pendiente. El GPS de comprobación
    // (`gpsLat/gpsLng`) NO se usa como destino: es otro dato.
    const { direccionEntrega, barrioEntrega, entregaLat, entregaLng } = parsed.data
    let ubicacionEntrega: { lat: number; lng: number } | null = null
    let coordsDeLink: { lat: number; lng: number } | null = null
    if (!entregarAhora) {
      const trajoUbicacion = entregaLat != null || entregaLng != null
      ubicacionEntrega = trajoUbicacion ? ubicacionEntregaValida(entregaLat, entregaLng) : null
      if (trajoUbicacion && !ubicacionEntrega) {
        return apiError('La ubicación del domicilio debe traer latitud y longitud válidas.', 422, { code: 'UBICACION_ENTREGA_INVALIDA' })
      }
      // I/O de red (expandir link corto) FUERA del lock: solo para un cliente real
      // sin coords almacenadas y con link de ubicación.
      if (!isConsumidorFinalCanonical(clienteId)) {
        const c = await prisma.cliente.findUnique({
          where: { id: clienteId },
          select: { lat: true, lng: true, linkUbicacion: true },
        })
        if (c && !(c.lat != null && c.lng != null) && c.linkUbicacion) {
          coordsDeLink = await resolverCoordsDeLink(c.linkUbicacion)
        }
      }
    }

    // FASE 7 (ADR-OFFLINE-001, §11): timestamps de la venta espontánea.
    const serverReceivedAt = new Date()
    const occurredAt = parsed.data.occurredAt ? new Date(parsed.data.occurredAt) : null
    const capturedAt = parsed.data.capturedAt ? new Date(parsed.data.capturedAt) : null
    const clasificacionTemporal = clasificarVentaLibre({
      occurredAt,
      capturedAt,
      serverReceivedAt,
    })
    // Métricas de observabilidad (§24): no bloquean la venta, solo la señalan.
    if (clasificacionTemporal === 'TARDIA') incrementMetric('venta_libre_tardia_count')
    if (clasificacionTemporal === 'SOSPECHOSA') incrementMetric('venta_libre_sospechosa_count')

    // BLOQUEAR_PRECIOS_REPARTIDOR — REPARTIDOR cannot set precioManual on any item.
    // Check `!== undefined` (not `> 0`) so any override is rejected. The schema
    // also rejects precioManual=0 with a validation error, but the route's own
    // defense must not depend on the schema's specifics.
    const bloquearPrecios = await getConfigBool('BLOQUEAR_PRECIOS_REPARTIDOR', false)
    if (bloquearPrecios && authResult.user?.role === 'REPARTIDOR') {
      const hasPrecioManual = items.some(i => i.precioManual !== undefined)
      if (hasPrecioManual) {
        return apiError('Los repartidores no pueden modificar precios', 403, { code: 'PRECIO_NO_AUTORIZADO' })
      }
    }
    // #1057: un precio a mano solo lo pone quien tiene el permiso.
    // #1246 (decisión del PO, 14 dic): ninguna pantalla manda precio a mano a venta libre, y la marca de
    // «reenvío offline» y la fecha de la venta las pone el cliente; por eso ya no abren la puerta: sin el
    // permiso vigente, 403. Única excepción: una venta que YA se guardó con ese `offlineId` (el cliente no
    // recibió la respuesta y reintenta) se devuelve tal cual más abajo, nunca un 403 sobre algo ya guardado.
    const hayManual = hayPrecioManual(items)
    const permisoPrecio = hayManual ? await leerPermisoPrecios(authResult.user?.id) : null
    const actorPuedePrecios = permisoPrecio?.manual === true
    if (hayManual && !actorPuedePrecios) {
      const yaGuardada = offlineId
        ? await prisma.pedido.findUnique({ where: { offlineId }, select: { id: true } })
        : null
      if (!yaGuardada) {
        incrementMetric('venta_libre_precio_manual_sin_permiso_count')
        logger.warn({ userId: authResult.user?.id }, 'Venta libre con precio a mano sin permiso: rechazada (#1246)')
        return respuestaSinPermisoPrecio()
      }
    }
    const pagosData = pagos || []
    const totalPagado = pagosData.reduce((sum, p) => sum + p.monto, 0)

    // ADR-PAGO-REPORTADO-CONFIRMADO-001 §2: qué métodos nacen REPORTADO (override
    // de `Config.METODOS_REQUIEREN_CONFIRMACION`; default = tabla del ADR).
    const metodosConfirmacion = parseMetodosRequierenConfirmacion(
      await getConfig('METODOS_REQUIEREN_CONFIRMACION'),
    )

    // Snapshot de datos de empresa: lectura simple fuera del lock.
    // Se guarda en la factura para que quede inmutable al momento de emisión.
    const empresaSnapshot = await getFacturaEmpresaSnapshot()

    // La referencia offline viene del cliente y NO es un nombre de archivo.
    // Un reenvío no puede sobrescribir el comprobante de una venta anterior.
    // I/O fuera del candado; la autorización/estado se revalidan en la tx.
    let fotoUrl = fotoEntrega
    if (entregarAhora && fotoEntrega && isBase64Image(fotoEntrega)) {
      const [mision, yaGuardada] = await Promise.all([
        prisma.embarque.findUnique({ where: { id: embarqueId }, select: { estado: true, trabajador: { select: { userId: true, activo: true } } } }),
        offlineId ? prisma.pedido.findUnique({ where: { offlineId }, select: { id: true } }) : null,
      ])
      if (!mision) return apiError('Embarque no válido o cerrado', 400)
      if (authResult.user?.role === 'REPARTIDOR' && (!authResult.user?.id || mision.trabajador.userId !== authResult.user.id))
        return apiError('No tienes acceso a este embarque', 403, { code: 'EMBARQUE_NO_PERTENECE' })
      // Una referencia ya guardada puede verificarse después del cierre; no
      // volver a subir su foto. Las nuevas ventas del repartidor requieren una
      // misión realmente despachada (preflight para evitar I/O innecesario).
      if (!yaGuardada && authResult.user?.role === 'REPARTIDOR') {
        if (!mision.trabajador.activo) return apiError('No tienes acceso a este embarque', 403, { code: 'EMBARQUE_NO_PERTENECE' })
        if (mision.estado === 'ABIERTO') {
          return apiError('El embarque aún no sale a ruta; no puedes registrar ventas.', 400, { code: 'EMBARQUE_AUN_NO_DESPACHADO' })
        }
      }
      if (!yaGuardada && (mision.estado === 'ABIERTO' || mision.estado === 'EN_RUTA')) {
        const uploadedUrl = await uploadBase64Foto(fotoEntrega, `venta-libre/${generateUUID()}.jpg`)
        if (uploadedUrl) fotoUrl = uploadedUrl
      }
    }

    // FASE 0 (ADR-CONCURRENCIA-001): lock `SECUENCIA:pedido` (paridad con el
    // resto de creadores de pedidos). `Pedido.numero` sale de la misma
    // secuencia que CrearPedido (`getNextNumero`, ver más abajo).
    // #1246: true cuando el `offlineId` ya estaba guardado y se devuelve esa venta sin crear otra.
    let reenvioDeGuardada = false
    let pedidoAfectado: string | null = null
    const result = await withAdvisoryLock('SECUENCIA', 'pedido', async (tx) => {
      reenvioDeGuardada = false
      pedidoAfectado = null
      // #1222 fase 2: los pagos de esta venta quedan registrados por el usuario de la sesión (lo pone la base).
      await fijarUsuarioDeCambio(tx, authResult.user?.id)
      // BONO es crédito del cliente existente, no dinero de ruta. Mantener
      // SECUENCIA → CARTERA → PEDIDO → CARGA para serializar con cobros y entregas.
      if (pagosData.some(p => p.metodo === 'BONO' && p.monto > 0) && !isConsumidorFinalCanonical(clienteId))
        await acquireAdvisoryLockTx(tx, 'CARTERA', clienteId)
      // #452: misma autoridad física que asignación/cierre, después de SECUENCIA.
      for (const pedidoId of [...new Set([pedidoOrigenId, reasignacionEscasez?.candidatoId].filter((v): v is string => Boolean(v)))].sort()) await acquireAdvisoryLockTx(tx, 'PEDIDO', pedidoId)
      await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', embarqueId)
      // 1. Verificar embarque y autorización antes de revelar un reenvío.
      const embarque = await tx.embarque.findUnique({
        where: { id: embarqueId },
        include: { trabajador: { include: { user: true } } },
      })
      if (!embarque) {
        throw new Error('EMBARQUE_INVALIDO')
      }

      // 2. Verificar que el repartidor es dueño del embarque (si es repartidor)
      const userRole = authResult.user?.role
      const userId = authResult.user?.id
      if (userRole === 'REPARTIDOR') {
        const trabajador = await tx.trabajador.findFirst({
          where: { userId },
          select: { id: true },
        })
        if (!trabajador || embarque.trabajadorId !== trabajador.id) {
          throw new Error('EMBARQUE_NO_PERTENECE')
        }
      }

      // Reenvío después de autorización, antes del estado y precios actuales.
      if (offlineId) {
        const existente = await tx.pedido.findUnique({ where: { offlineId } })
        if (existente) {
          // Una clave reutilizada no identifica cualquier pedido ni permite
          // leer datos de otro cliente/embarque. El origen conserva la venta
          // aunque una entrega posterior cambie la asignación actual.
          if (existente.origen !== 'VENTA_LIBRE' || existente.clienteId !== clienteId || (existente.pedidoOrigenId ?? null) !== (pedidoOrigenId ?? null) ||
              (negocioOrigenEsperado !== undefined && existente.negocioId !== negocioOrigenEsperado) ||
              (existente.embarqueOrigenId ?? existente.embarqueId) !== embarqueId)
            throw new Error('VENTA_LIBRE_REFERENCIA_DISTINTA')

          if (userRole === 'REPARTIDOR' && existente.createdById !== userId)
            throw new Error('VENTA_LIBRE_REFERENCIA_DISTINTA')

          if ((pedidoOrigenId && !existente.huellaVentaRuta) || (existente.huellaVentaRuta && existente.huellaVentaRuta !== huellaVentaRuta))
            throw new Error('VENTA_LIBRE_REFERENCIA_DISTINTA')

          // Ya existe, devolver el existente (upsert). #1246 (H-PREC-144): si el reenvío trae otro contenido,
          // la venta guardada no cambia, pero la diferencia queda registrada y alertada.
          reenvioDeGuardada = true
          const guardados = await tx.pedidoItem.findMany({
            where: { pedidoId: existente.id },
            select: { producto: true, cantPedido: true, precio: true, precioOrigen: true },
          })
          const diferencias = diferenciasReenvioVentaLibre(items, guardados)
          if (diferencias.length > 0) {
            incrementMetric('venta_libre_reenvio_distinto_count')
            logger.warn({ userId: authResult.user?.id, pedidoId: existente.id, diferencias }, 'Venta libre: reenvío distinto de la venta guardada; se conserva la guardada (#1246)')
          }
          return existente
        }
      }

      if (fechaExtra && fechaExtra < todayStringBogota()) throw new Error('VENTA_LIBRE_FECHA_PASADA')

      if (userRole === 'REPARTIDOR' && !embarque.trabajador.activo)
        throw new Error('EMBARQUE_NO_PERTENECE')

      if (userRole === 'REPARTIDOR' && embarque.estado === 'ABIERTO')
        throw new Error('EMBARQUE_AUN_NO_DESPACHADO')

      if ((userRole === 'REPARTIDOR' && embarque.estado !== 'EN_RUTA') || (embarque.estado !== 'ABIERTO' && embarque.estado !== 'EN_RUTA'))
        throw new Error('EMBARQUE_INVALIDO')

      const origen = pedidoOrigenId ? await tx.pedido.findUnique({
        where: { id: pedidoOrigenId },
        select: { id: true, clienteId: true, negocioId: true, embarqueId: true, estadoEntrega: true, negocio: true,
          direccionEntrega: true, barrioEntrega: true, reservaParcialEmbarque: true },
      }) : null
      if (pedidoOrigenId && (!origen || origen.clienteId !== clienteId || origen.embarqueId !== embarqueId ||
          origen.estadoEntrega === 'CANCELADO' || origen.estadoEntrega === 'ANULADO' || isConsumidorFinalCanonical(clienteId) ||
          (negocioOrigenEsperado !== undefined && origen.negocioId !== negocioOrigenEsperado) ||
          (origen.negocio && origen.negocio.clienteId !== origen.clienteId) ||
          items.some(i => i.precioManual !== undefined) || embarque.estado !== 'EN_RUTA'))
        throw new Error('EXTRA_ORIGEN_INVALIDO')
      if (origen?.reservaParcialEmbarque) throw new CompromisoFisicoError('RESERVA_REQUIERE_REASIGNAR','El pedido tiene cantidades pendientes de asignación. Replanifica el original antes de crear un adicional.')
      // Se comprueba mercancía libre antes de crear el extra. El original no
      // cambia: el nuevo pedido consume solo la carga no comprometida.
      const compromiso = entregarAhora ? await prepararAumentoCompromiso(tx, embarqueId) : null
      // En ruta toda venta consume mercancía real, también la anónima sin
      // pedido origen. ABIERTO sin carga conserva compatibilidad histórica.
      if (compromiso && !compromiso.antes && (origen || compromiso.estado === 'EN_RUTA'))
        throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', 'Verifica la carga antes de ofrecer unidades adicionales.')
      // Si la recarga ya liberó mercancía, no quitar ningún pedido.
      if (compromiso?.antes && origen && reasignacionEscasez) {
        const libre = compromiso.antes.disponible
        if (Object.values(libre).some(n => n < 0)) throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', 'Ya hay cantidades comprometidas sin mercancía. Revisa la ruta.')
        const deficit = deficitExtra(libre, items)
        if (Object.values(deficit).some(n => n > 0)) {
          await aplicarEscasezExacta(tx, { embarqueId, pedidoOrigenId: origen.id, clienteOrigenId: origen.clienteId, deficit,
            candidatoId: reasignacionEscasez.candidatoId, actorId: authResult.user?.id ?? '' })
          pedidoAfectado = reasignacionEscasez.candidatoId
        }
      }

      // 3. Resolver cliente
      const clienteFinalId = clienteId
      const esAnonimo = isConsumidorFinalCanonical(clienteId)
      const cliente = await tx.cliente.findUnique({ where: { id: clienteId } })

      if (!cliente && !esAnonimo) {
        throw new Error('CLIENTE_NOT_FOUND')
      }

      // FIX consumidor-final-duplicado: asegurar el cliente canónico antes
      // de crear el pedido. Si no existe, lo creamos atómicamente para evitar
      // FK violation en entornos sin seed/migración.
      if (esAnonimo) {
        await ensureConsumidorFinalCanonical(tx)
      }

      // 4. Forzar canal DOMICILIO
      const canal: Canal = 'DOMICILIO'

      // 5. Resolver precios
      const itemsParaPrecios = items
        .filter(i => i.cantidad > 0)
        .map(i => ({
          codigo: i.producto as ProductCode,
          cantidad: i.cantidad,
          precioManual: i.precioManual,
        }))

      const preciosResueltos = await resolverPreciosPedido(itemsParaPrecios, canal, clienteId, origen?.negocioId ?? null, tx)
      // La excepción no corresponde a repartidores ni a reenvíos sin permiso.
      const violaciones = await validarPreciosMinimos(
        preciosResueltos, canal, tx, authResult.user?.role === 'ADMIN' && permisoPrecio?.excepcionMinimo === true,
      )
      if (violaciones.length > 0) {
        throw new PrecioBajoMinimoError(violaciones)
      }
      const precioMap: Record<string, number> = {}
      const origenMap: Record<string, string> = {}
      for (const pr of preciosResueltos) {
        precioMap[pr.codigo] = pr.precio
        origenMap[pr.codigo] = pr.origen
      }

      const total = preciosResueltos.reduce((sum, pr) => sum + Math.round(pr.subtotal * 100), 0) / 100

      if ((origen && !bloquearPrecios && totalEsperado === undefined) || (totalEsperado !== undefined && Math.round(totalEsperado * 100) !== Math.round(total * 100)))
        throw new Error(origen ? 'EXTRA_PRECIO_CAMBIO' : 'VENTA_LIBRE_PRECIO_CAMBIO')
      // FIX venta-libre-sobrepago: `totalPagado` (arriba) es la suma cruda de
      // los pagos capturados y puede superar `total` (el cliente paga con un
      // billete grande). Sin normalizar, `Pedido.saldo`/`totalPagado` violaban
      // los constraints `chk_pedido_saldo_nonneg`/`chk_pedido_montopagado_le_total`
      // (500 de Postgres). `normalizarPagos` acota lo aplicado al pedido y separa
      // el excedente — mismo patrón ya usado en `CrearPedidoUseCase`.
      const { pagosAplicados, excedente } = normalizarPagos(pagosData, total)
      const totalPagadoAplicado = pagosAplicados.reduce((sum, p) => sum + p.monto, 0)
      const bonoSolicitado = montoBonoDePagos(pagosData)
      const bonoAplicado = montoBonoDePagos(pagosAplicados)
      // Un excedente de BONO no puede convertirse en saldo a favor nuevo.
      if (bonoSolicitado !== bonoAplicado) throw new BonoSaldoFavorError('BONO_EXCEDE_TOTAL', 422, 'El BONO excede el valor pendiente de esta venta. Revisa los importes.')
      if (bonoAplicado > 0) await consumirBonoDeSaldoFavor(tx, clienteId, bonoAplicado)

      // 6. Validar pagos según tipo de cliente
      if (esAnonimo || (cliente && !puedeFiar(cliente, esAnonimo))) {
        if (totalPagado < total) {
          throw new Error('PAGO_COMPLETO_OBLIGATORIO')
        }
      }

      // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: la entrega define el estado.
      const estadoEntregaFinal = entregarAhora ? EstadoEntrega.ENTREGADO : EstadoEntrega.PENDIENTE
      // estadoPago PROYECTADO con el estado real: prepago + entrega pendiente → ANTICIPADO (G5.1).
      const estadoPago = calcularEstadoPago(total, totalPagadoAplicado, estadoEntregaFinal)

      // 6b. F1 (Autoridad de Crédito): consulta de pendientes + decisión
      // consolidadas en GetFiadoStatusUseCase — MISMA autoridad que usan
      // PreviewPedidoUseCase y CrearPedidoUseCase. Antes esta ruta
      // reimplementaba a mano tanto la consulta (tx.pedido.findMany, igual
      // a PrismaPedidoRepository.findPendingByCliente) como la decisión
      // (puedeCrearPedido). `puedeFiar` (arriba) sigue siendo un guard
      // propio de esta ruta, no duplicado en ningún otro lado.
      let excepcionCreditoAplicada: string | undefined
      if (!esAnonimo && cliente && puedeFiar(cliente, esAnonimo)) {
        const fiadoStatus = await fiadoAuthority.execute({
          clienteId: cliente.id,
          operacion: { total, totalPagado: totalPagadoAplicado },
          excepcionId,
          tx,
        })
        if (fiadoStatus.errorDeuda) {
          throw new Error(`CLIENTE_DEBE: ${fiadoStatus.errorDeuda}`)
        }
        if (fiadoStatus.excepcionAplicada) {
          excepcionCreditoAplicada = fiadoStatus.excepcionAplicada.id
        }
      }

      // #1245: una unidad cobrada nunca se guarda a $0 porque su producto no tiene precio. Va
      // DESPUÉS del dedup: el reenvío de una venta ya guardada devuelve la guardada.
      exigirPreciosResueltos(preciosResueltos.map(pr => ({ codigo: pr.codigo, cantidad: pr.cantidad, precio: pr.precio })))

      // 7b. Suficiencia del destino de la entrega posterior (D3/D4) — MISMA
      // política y autoridad que Preview/Crear/Actualizar. Va DESPUÉS del
      // dedup por offlineId (un reintento de algo ya creado no se rechaza) y
      // ANTES de cualquier escritura. El carácter anónimo no es excepción.
      let snapshotDireccion: string | undefined
      let snapshotBarrio: string | undefined
      if (requiereEntregaSuficiente({ canal, estadoEntrega: estadoEntregaFinal })) {
        const entrega = resolverEntrega({
          canal: 'DOMICILIO',
          pedidoCoords: ubicacionEntrega,
          overrideDireccion: direccionEntrega ?? origen?.direccionEntrega ?? undefined,
          overrideBarrio: barrioEntrega ?? origen?.barrioEntrega ?? undefined,
          cliente: cliente
            ? { direccion: cliente.direccion, barrio: cliente.barrio, referencia: cliente.referencia, linkUbicacion: cliente.linkUbicacion, lat: cliente.lat, lng: cliente.lng, geocodeOrigen: cliente.geocodeOrigen }
            : null,
          negocio: origen?.negocio ?? null,
          coordsDeLink,
        })
        if (entrega.estado === 'INSUFICIENTE') throw new Error('ENTREGA_INSUFICIENTE')
        // Snapshot de texto solo si difiere de lo que ya resuelve el cliente.
        const resuelta = pickDireccionTexto({ cliente: cliente ? { direccion: cliente.direccion, barrio: cliente.barrio } : null, negocio: origen?.negocio ?? null })
        const dirAcordada = direccionEntrega ?? origen?.direccionEntrega ?? undefined
        const barrioAcordado = barrioEntrega ?? origen?.barrioEntrega ?? undefined
        if ((dirAcordada || '') !== resuelta.direccion || (barrioAcordado || '') !== resuelta.barrio) {
          snapshotDireccion = dirAcordada || undefined
          snapshotBarrio = barrioAcordado || undefined
        }
      }

      // 8. Crear pedido
      // Sprint 3 (C-2 Fase 1): legacy fields se computan desde items[]
      // vía buildPedidoLegacyFields() — única fuente de verdad.
      // Antes: 18 líneas hardcoded con split incorrecto del botellón
      // (siempre iba a Dom aunque el canal fuera PUNTO).
      const itemsParaLegacy = itemsParaPrecios.map(i => ({
        producto: i.codigo,
        cantidad: i.cantidad,
        // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: si la entrega queda pendiente,
        // no hay unidades entregadas todavía (cantEntrega = 0).
        cantEntrega: entregarAhora ? i.cantidad : 0,
        precio: precioMap[i.codigo] || 0,
      }))
      const legacyFields = buildPedidoLegacyFields(
        itemsParaLegacy,
        canal as Canal,
      )

      // Misma secuencia que CrearPedido (desde #401 también es el DEFAULT).
      const numero = await getNextNumero(tx, { model: 'pedido' })
      const pedido = await tx.pedido.create({
        data: {
          numero,
          clienteId: clienteFinalId,
          negocioId: origen?.negocioId ?? null,
          pedidoOrigenId: origen?.id ?? null,
          huellaVentaRuta,
          createdById: authResult.user?.id,
          canal,
          origen: OrigenPedido.VENTA_LIBRE,
          estadoEntrega: estadoEntregaFinal,
          estadoPago,
          estado: estadoEntregaFinal, // legacy
          // #989/#602: una venta libre entregada al crearse guarda el día de su entrega en la misma
          // transacción. Es la hora del registro en el servidor; no se asigna `entregadoPorId`
          // (el embarque no prueba quién entregó ni debe mover la comisión).
          entregadoAt: entregarAhora ? serverReceivedAt : null,
          ...(origen && !entregarAhora && fechaExtra ? { fechaEntrega: startOfDayBogota(fechaExtra), entregaNoAntesDe: horaExtra ?? null } : {}),
          fecha: serverReceivedAt, // mismo instante que `entregadoAt`
          // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: si se entrega después, el pedido
          // NO queda asignado a un embarque (queda planificable); pero el embarque
          // de origen se conserva para conciliar el `Pago` en su cierre (§0).
          embarqueId: entregarAhora ? embarqueId : null,
          embarqueOrigenId: embarqueId,
          total,
          totalPagado: totalPagadoAplicado,
          saldo: total - totalPagadoAplicado,
          obs: obs || (entregarAhora ? 'Venta libre en ruta' : 'Venta libre en ruta (entrega posterior)'),
          fotoEntrega: entregarAhora ? (fotoUrl || null) : null,
          gpsLat: gpsLat || null,
          gpsLng: gpsLng || null,
          // Destino propio de la entrega posterior (≠ GPS de comprobación).
          direccionEntrega: snapshotDireccion ?? null,
          barrioEntrega: snapshotBarrio ?? null,
          entregaLat: ubicacionEntrega?.lat ?? null,
          entregaLng: ubicacionEntrega?.lng ?? null,
          offlineId: offlineId || null,
          occurredAt: occurredAt ?? null,
          capturedAt: capturedAt ?? null,
          serverReceivedAt,
          clasificacionTemporal,
          ...legacyFields,
          items: {
            create: itemsParaPrecios.map(i => ({
              producto: i.codigo,
              cantPedido: i.cantidad,
              cantEntrega: entregarAhora ? i.cantidad : 0,
              precio: precioMap[i.codigo] || 0,
              // #1060 F5: el origen del precio (tabla, tramo, cliente o `manual`) se guarda igual que en un pedido; sin él
              // una venta con precio a mano sin autorizar no la vería la alerta PRECIO_MANUAL_SIN_AUTORIZAR.
              precioOrigen: origenMap[i.codigo] ?? 'base',
              subtotal: importeLinea(precioMap[i.codigo] || 0, i.cantidad),
            })),
          },
        },
        include: { items: true },
      })

      if (compromiso) await exigirCompromisoFisico(tx, embarqueId, compromiso.estado, compromiso.antes)

      // 8b. F2 (Excepciones de Crédito): consumo atómico, una sola vez —
      // mismo mecanismo que CrearPedidoUseCase (WHERE pedidoId: null).
      if (excepcionCreditoAplicada) {
        const consumo = await tx.pedidoExcepcionCredito.updateMany({
          where: { id: excepcionCreditoAplicada, pedidoId: null },
          data: { pedidoId: pedido.id },
        })
        if (consumo.count === 0) {
          throw new Error('EXCEPCION_CREDITO_YA_CONSUMIDA')
        }
      }

      // 9. Crear pagos
      // ADR-PAGO-REPORTADO-CONFIRMADO-001: un pago digital cobrado en ruta
      // nace REPORTADO (el escritorio verifica que el dinero entró); efectivo
      // nace CONFIRMADO (custodia física → cierre de embarque).
      for (const pago of pagosAplicados) {
        const registrado = await tx.pago.create({
          data: {
            pedidoId: pedido.id,
            metodo: pago.metodo as MetodoPago,
            monto: pago.monto,
            // ADR-PAGO-EMBARQUE-CAPTURA-001: la venta libre se cobra EN la misión
            // `embarqueId` (embarque validado como del contexto de esta venta).
            embarqueId,
            ...datosConfirmacionInicial(pago.metodo, metodosConfirmacion),
          },
        })
        if (pago.metodo === 'BONO' && pago.monto > 0) await logAudit({
          id: idConsumoBonoPago(registrado.id), entidad: 'Pago', registroId: registrado.id, accion: 'CREATE',
          usuarioId: userId, datos: { operacion: OPERACION_CONSUMO_BONO, clienteId: clienteFinalId, metodo: 'BONO', monto: Number(registrado.monto) },
        }, tx)
      }

      // FIX venta-libre-sobrepago: excedente sobre `total` (ej. pago con billete
      // grande) se acredita como saldo a favor del cliente de la venta — mismo
      // criterio que `CrearPedidoUseCase`. Nota: si `clienteFinalId` es el
      // canónico `CONSUMIDOR_FINAL` (venta anónima), el crédito queda en esa
      // cuenta compartida; es el mismo comportamiento ya existente en
      // `CrearPedidoUseCase` hoy, no una regla nueva de esta corrección — sigue
      // registrado como brecha aparte en `docs/AGUA_BAMBU_INTEGRIDAD_COMERCIAL_CONVERGENCIA_v1.0.md` §3.
      if (excedente > 0) {
        await tx.cliente.update({
          where: { id: clienteFinalId },
          data: { saldoFavor: { increment: excedente } },
        })
      }

      // FASE FINAL (ADR-MONETARIO-001, §12): proyección de auditoría de los pagos.
      if (totalPagadoAplicado > 0) {
        await registrarReceivableEntry(tx, {
          pedidoId: pedido.id,
          clienteId: clienteFinalId,
          tipo: 'PAGO',
          monto: totalPagadoAplicado,
          saldoResultante: total - totalPagadoAplicado,
          totalPagadoResultante: totalPagadoAplicado,
          offlineId,
        })
      }

      // 10. SIEMPRE crear factura (Consumidor Final si anónimo)
      const facturaClienteId = esAnonimo ? CANONICAL_CONSUMIDOR_FINAL_ID : clienteFinalId

      // FASE 0 (ADR-CONCURRENCIA-001): lock de secuencia de factura en la
      // MISMA tx (multi-lock, orden SECUENCIA:pedido → SECUENCIA:factura).
      // Factura.numero ya usa secuencia atómica (factura_numero_seq), pero se
      // conserva el lock defensivo por paridad con POST /api/facturas.
      await acquireAdvisoryLockTx(tx, 'SECUENCIA', 'factura')
      const facturaNum = await getNextNumero(tx, { model: 'factura', field: 'numero' })

      await tx.factura.create({
        data: {
          numero: `FAC-${facturaNum.toString().padStart(5, '0')}`,
          clienteId: facturaClienteId,
          negocioId: origen?.negocioId ?? null,
          pedidoId: pedido.id,
          subtotal: total,
          total,
          saldo: total - totalPagadoAplicado,
          montoPagado: totalPagadoAplicado,
          estado: totalPagadoAplicado >= total ? 'PAGADA' : (totalPagadoAplicado > 0 ? 'PARCIAL' : 'EMITIDA'),
          ...empresaSnapshot,
        },
      })

      await logAudit({
        entidad: 'Pedido',
        registroId: pedido.id,
        accion: 'CREATE',
        datos: { numero: pedido.numero, origen: 'VENTA_LIBRE', total: Number(pedido.total), embarqueId, entregado: entregarAhora },
        usuarioId: authResult.user?.id,
      }, tx)
      return pedido
    })

    // El conductor solo necesita el acuse para limpiar su comando durable;
    // el pedido completo puede traer montos ocultos o haber sido reasignado.
    const respuestaPedido = authResult.user?.role === 'REPARTIDOR'
      ? { id: result.id, numero: result.numero }
      : result
    if (reenvioDeGuardada) return apiSuccess({ pedido: respuestaPedido }, 201)

    // #1060 F5: el precio a mano que puso quien tiene el permiso queda marcado como autorizado (autor y fecha),
    // igual que al crear un pedido; el de una venta de la cola sin permiso queda sin marca para que lo revise un titular.
    // #1246: un reenvío de una venta ya guardada no autoriza a posteriori lo que se guardó sin autorización.
    if (actorPuedePrecios && authResult.user?.id ) {
      await marcarPreciosManualesAutorizados(result.id, authResult.user.id, items.filter(i => i.precioManual !== undefined).map(i => i.producto))
    }

    if (pedidoAfectado) publishRealtimeEvent('pedido.updated', pedidoAfectado).catch(() => {})
    publishRealtimeEvent('pedido.created', result.id).catch(() => {})
    publishRealtimeEvent('embarque.updated', embarqueId).catch(() => {})

    return apiSuccess({ pedido: respuestaPedido }, 201)
  } catch (error) {
    if (error instanceof BonoSaldoFavorError) return apiError(error.message, error.status, { code: error.code })
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    if (error instanceof Error) {
      if (error instanceof CompromisoFisicoError) return apiError(error.message, 409, { code: error.code })
      if (error.message === 'EXTRA_ORIGEN_INVALIDO') return apiError('El pedido de origen no pertenece a esta cuenta y ruta activa, o no admite adicionales.', 409)
      if (error.message === 'VENTA_LIBRE_PRECIO_CAMBIO') return apiError('El precio de la venta cambió. Revisa el importe antes de registrarla.', 409)
      if (error.message === 'EXTRA_PRECIO_CAMBIO') return apiError('Cambió el precio de las unidades adicionales. Actualiza antes de cobrar.', 409)
      if (error.message === 'VENTA_LIBRE_FECHA_PASADA') return apiError('La fecha acordada ya pasó. Revisa la programación.', 400)
      if (error.message === 'VENTA_LIBRE_REFERENCIA_DISTINTA') return apiError('Esta referencia corresponde a otra operación. Verifica antes de reenviar.', 409)
      if (error.message === 'EMBARQUE_AUN_NO_DESPACHADO') return apiError('El embarque aún no sale a ruta; no puedes registrar ventas.', 400, { code: 'EMBARQUE_AUN_NO_DESPACHADO' })
      if (error.message === 'EMBARQUE_INVALIDO') return apiError('Embarque no válido o cerrado', 400)
      if (error.message === 'EMBARQUE_NO_PERTENECE') return apiError('No tienes acceso a este embarque', 403, { code: 'EMBARQUE_NO_PERTENECE' })
      if (error.message === 'CLIENTE_NOT_FOUND') return apiError('Cliente no encontrado', 404)
      if (error.message === 'PAGO_COMPLETO_OBLIGATORIO') return apiError('Cliente no verificado/anónimo debe pagar completo', 400)
      if (error.message.startsWith('CLIENTE_DEBE:')) return apiError(error.message.replace('CLIENTE_DEBE: ', ''), 400)
      if (error.message === 'EXCEPCION_CREDITO_YA_CONSUMIDA') return apiError('La excepción de crédito ya fue utilizada por otro pedido', 409)
      if (error instanceof PrecioBajoMinimoError) {
        return apiError('Hay precios por debajo del mínimo de venta. Corrige el precio para guardar la venta.', 422, { code: 'PRECIO_BAJO_MINIMO', violaciones: error.violaciones })
      }
      const sinPrecio = await mapPrecioNoResueltoError(error, 'venta')
      if (sinPrecio) return apiError(sinPrecio.message, sinPrecio.status, { code: sinPrecio.code, productos: sinPrecio.productos })
      if (error.message === 'ENTREGA_INSUFICIENTE') {
        return apiError('Necesitamos información para localizar el domicilio: una dirección escrita o una ubicación.', 422, { code: 'ENTREGA_INSUFICIENTE' })
      }
    }
    logger.error({ err: error instanceof Error ? error.stack || error.message : 'Unknown' }, 'Error creando venta libre:')
    return apiError('Error creando venta libre')
  }
}