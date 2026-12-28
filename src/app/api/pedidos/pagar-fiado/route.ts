import { trabajadorAptoReparto } from '@/lib/trabajador-reparto'
import type { Prisma } from '@prisma/client'
import { clienteIdDeLectura, exigirClienteNoUnificado } from '@/lib/clientes-unificacion'
import { respuestaErrorCliente } from '@/lib/clientes-error'
import { randomUUID } from 'crypto'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { NextRequest } from 'next/server'
import { requireRole } from '@/lib/auth-check'
import { PagarFiadoSchema } from '@/lib/validators'
import { withAdvisoryLock } from '@/lib/locks'
import { logAudit } from '@/lib/audit'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { publishRealtimeEvent } from '@/lib/realtime'
import { notifyEvent } from '@/lib/notifications/notify-event'
import { NotificationEventType } from '@/lib/notifications/event-types'
import { prisma } from '@/lib/prisma'
import { datosConfirmacionInicial } from '@/lib/pago-confirmacion'
import { isConsumidorFinalCanonical } from '@/lib/cliente-canonical'
import { gestionAdminSinEmbarqueActiva } from '@/lib/gestion-admin'
import { diaBogota, validarFechaHechoOficina } from '@/lib/gestion-admin-fecha'
import { nominaQueCubre } from '@/lib/nomina-cobertura'
import { todayStringBogota } from '@/lib/dates'
import { cobroDelDiaSinEspejoActivo } from '@/lib/cobro-dia-sin-espejo-flag'
import { EntregaOficinaError, ESTADO_HTTP_OFICINA } from '@/modules/pedidos/domain/services/entrega-oficina.errors'
import { idResultadoFiado, huellaCobroFiado, prepararCobroFiado, prepararCobroEntrega, leerResultadoFiado, errorCobroPedido } from '@/lib/fiados-cobro-server'
import { BonoSaldoFavorError, consumirBonoDeSaldoFavor } from '@/lib/bono-saldo-favor'
import { acreditarSobranteSaldoFavor, aplicarFondosAPedidos, fondosDesdePagos } from '@/lib/cobro-fifo-aplicar'
import { grupoDesdeParametro, type GrupoDeuda, type ResultadoCobroFiado } from '@/lib/fiados-cobro'
import { esPedidoTrasladado, MENSAJE_PEDIDO_TRASLADADO } from '@/lib/pedido-trasladado'

/** #772: un BONO sin respaldo o no aplicable nunca puede pagar deuda ni generar crédito.
 * La excepción hace ROLLBACK del lock CARTERA, incluso si había cobros previos
 * en la misma solicitud. No retornar una Response después de escrituras.
 */
/** #1039: el negocio elegido debe ser de este cliente; si no, el cobro podría ir a la deuda de otra persona. */
async function grupoAjeno(clienteId: string, grupo: GrupoDeuda | undefined, db: Pick<Prisma.TransactionClient, 'negocio'> = prisma): Promise<Response | null> {
  if (!grupo?.negocioId) return null
  const negocio = await db.negocio.findUnique({ where: { id: grupo.negocioId }, select: { clienteId: true } })
  return negocio?.clienteId === clienteId ? null
    : apiError('Ese negocio no pertenece a este cliente. Vuelve a abrir el cobro desde Fiados.', 400, { code: 'NEGOCIO_AJENO' })
}

class BonoSinDeudaError extends Error {
  readonly code = 'BONO_SIN_DEUDA'
  constructor() { super('El BONO excede la deuda aplicable. Reduce el BONO o ajusta los medios de pago.') }
}

/** #515: revisión y resultados originales, independientes de la fecha de Pedidos. */
export async function GET(request: NextRequest) {
  const auth = await requireRole(['ADMIN', 'ASISTENTE', 'CONTADOR'])
  if (auth instanceof Response) return auth
  const q = request.nextUrl.searchParams
  try {
    if (q.get('recientes') === 'true') {
      const rows = await prisma.historial.findMany({ where: { entidad: 'Pedido', id: { startsWith: 'cobro-fiado:' } },
        orderBy: { fecha: 'desc' }, take: 10, select: { datos: true } })
      return apiSuccess({ resultados: rows.flatMap(row => {
        const registro = leerResultadoFiado(row.datos)
        return registro ? [registro.resultado] : []
      }) })
    }
    const solicitado = q.get('clienteId')
    let clienteId = solicitado
    if (!clienteId) return apiError('Indica el cliente', 400)
    const offlineId = q.get('offlineId')
    if (offlineId) {
      const row = await prisma.historial.findUnique({ where: { id: idResultadoFiado(offlineId) } })
      if (row?.registroId === clienteId) {
        const registro = leerResultadoFiado(row.datos)
        if (registro) return apiSuccess({ estado: 'REGISTRADO', ...registro.resultado, deduped: true })
      }
      const previos = await prisma.pago.findMany({ where: { offlineId, pedido: { clienteId } },
        select: { pedidoId: true, pedido: { select: { numero: true } } } })
      return apiSuccess({ estado: previos.length ? 'REGISTRADO_LEGACY' : 'NO_ENCONTRADO',
        pedidos: previos.map(p => ({ id: p.pedidoId, numero: p.pedido.numero })) })
    }
    clienteId = await clienteIdDeLectura(prisma, clienteId)
    // #1203: deudas del cliente alrededor del pedido que la oficina entrega (pantalla «Registrar entrega»).
    const entregaPedidoId = q.get('entregaPedidoId')
    if (entregaPedidoId) {
      const preparacionEntrega = await prepararCobroEntrega(clienteId, entregaPedidoId, prisma)
      return preparacionEntrega ? apiSuccess({ preparacionEntrega }) : apiError('Pedido no encontrado', 404)
    }
    const pedidoId = q.get('pedidoId') || undefined
    const grupo = grupoDesdeParametro(q.get('negocioId'))
    const ajeno = await grupoAjeno(clienteId, grupo)
    if (ajeno) return ajeno
    const preparacion = await prepararCobroFiado(clienteId, prisma, pedidoId, grupo)
    if (!preparacion) return apiError('Cliente no encontrado', 404)
    const rechazo = pedidoId ? errorCobroPedido(preparacion, clienteId) : null
    return rechazo ? apiError(rechazo.message, rechazo.status, { code: rechazo.code }) : apiSuccess({ preparacion })
  } catch (error) {
    logger.error({ err: error }, 'Error consultando cobro de fiado')
    return apiError('No se pudo consultar el cobro. Conserva su referencia y reintenta.', 500)
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireRole(['ADMIN', 'ASISTENTE'])
  if (auth instanceof Response) return auth
  try {
    const parsed = PagarFiadoSchema.safeParse(await request.json())
    if (!parsed.success) return apiError('Revisa los medios y montos del cobro', 400)
    const { clienteId, pedidoId, negocioId, monto, pagos, offlineId, versionDeuda, recibioDinero, repartidorId, fechaRecepcion } = parsed.data
    const oficina = recibioDinero !== undefined || repartidorId !== undefined || fechaRecepcion !== undefined
    const grupo: GrupoDeuda | undefined = negocioId === undefined ? undefined : { negocioId }
    // Sin grupo la huella es la de antes, para que un reintento de un cobro guardado sin conexión se reconozca.
    const huella = huellaCobroFiado({ clienteId, ...(pedidoId ? { pedidoId } : {}), ...(grupo ? { negocioId: grupo.negocioId } : {}),
      pagos, recibioDinero: recibioDinero ?? null, repartidorId: repartidorId ?? null, fechaRecepcion: fechaRecepcion ?? null })
    const outcome = await withAdvisoryLock('CARTERA', clienteId, async tx => {
      // Dedup antes de la versión: el pago registrado ya cambió la deuda.
      if (offlineId) {
        const row = await tx.historial.findUnique({ where: { id: idResultadoFiado(offlineId) } })
        if (row) {
          const registro = leerResultadoFiado(row.datos)
          if (!registro || row.registroId !== clienteId || registro.huella !== huella) return apiError(
            'Esta referencia corresponde a otro cobro. Consulta su resultado.', 409, { code: 'REFERENCIA_COBRO_DISTINTA' })
          return { resultado: { ...registro.resultado, deduped: true }, culminados: [] }
        }
        // No reconstruir un resumen histórico original ausente desde saldos actuales.
        const previos = await tx.pago.findMany({ where: { offlineId },
          select: { pedidoId: true, pedido: { select: { clienteId: true, numero: true } } } })
        if (previos.length) {
          const vigente = await clienteIdDeLectura(tx, clienteId)
          if (previos.some(p => p.pedido.clienteId !== vigente)) return apiError(
            'Esta referencia corresponde a otro cobro.', 409, { code: 'REFERENCIA_COBRO_DISTINTA' })
          return apiSuccess({ deduped: true, estado: 'REGISTRADO_LEGACY',
            mensaje: 'El cobro ya existe. Consulta sus pedidos; no vuelvas a registrarlo.',
            pedidos: previos.map(p => ({ id: p.pedidoId, numero: p.pedido.numero })) })
        }
      }
      await exigirClienteNoUnificado(tx, clienteId)
      const ajeno = await grupoAjeno(clienteId, grupo, tx)
      if (ajeno) return ajeno
      // TEMPORAL-SIN-EMBARQUE(#472): mismos permisos, responsabilidad y fechas.
      let recibidoPorId: string | null = null
      let ocurridoAt: Date | null = null
      let recepcion: ResultadoCobroFiado['recepcion']
      if (oficina) {
        if (auth.user?.role !== 'ADMIN') return apiError('Solo el administrador puede registrar quién recibió el dinero y cuándo.', 403, { code: 'SOLO_ADMIN' })
        if (!(await gestionAdminSinEmbarqueActiva())) return apiError('Esta función está desactivada por ahora. Consulta con el administrador del sistema.', 403, { code: 'FUNCION_DESACTIVADA' })
        if (!recibioDinero) throw new EntregaOficinaError('QUIEN_RECIBIO_REQUERIDO', 'Indica quién recibió el dinero.')
        const fecha = fechaRecepcion ? new Date(fechaRecepcion) : new Date()
        await validarFechaHechoOficina(tx, fecha, 'cobro')
        let nombreReceptor = 'Oficina'
        if (recibioDinero === 'REPARTIDOR') {
          if (!repartidorId) throw new EntregaOficinaError('QUIEN_RECIBIO_REQUERIDO', 'Para decir que lo recibió el repartidor, elige primero quién fue.')
          const trabajador = await tx.trabajador.findUnique({ where: { id: repartidorId }, select: { activo: true, usaMoto: true, capacidadKg: true, nombre: true } })
          if (!trabajadorAptoReparto(trabajador)) throw new EntregaOficinaError('REPARTIDOR_INVALIDO', 'Ese trabajador no aparece en la lista: solo se pueden elegir trabajadores activos con moto y capacidad válida.')
          if (await nominaQueCubre(tx, repartidorId, fecha)) throw new EntregaOficinaError('NOMINA_EXISTENTE', 'La nómina de ese repartidor para esa fecha ya está hecha. Elige una fecha de un período abierto o habla con quien liquida la nómina.')
          recibidoPorId = repartidorId
          nombreReceptor = trabajador.nombre
        }
        ocurridoAt = diaBogota(fecha) !== todayStringBogota() ? fecha : null
        recepcion = { quien: recibioDinero, nombre: nombreReceptor, fecha: fecha.toISOString() }
      }
      const candidatos = await tx.pedido.findMany({ where: { clienteId, saldo: { gt: 0 } }, select: { id: true }, orderBy: { id: 'asc' } })
      for (const p of candidatos) await acquireAdvisoryLockTx(tx, 'PEDIDO', p.id)
      const preparacion = await prepararCobroFiado(clienteId, tx, pedidoId, grupo)
      if (!preparacion) return apiError('Cliente no encontrado', 404)
      if (pedidoId) {
        const rechazo = errorCobroPedido(preparacion, clienteId, Math.round(monto * 100))
        if (rechazo) return apiError(rechazo.message, rechazo.status, { code: rechazo.code })
      }
      if (versionDeuda && versionDeuda !== preparacion.version) return apiError(
        'La deuda cambió desde que la revisaste. Actualiza el reparto antes de registrar el pago.', 409, { code: 'DEUDA_CAMBIO' })
      if (!preparacion.pedidos.length) return apiError('El cliente no tiene deudas pendientes de pedidos entregados', 400, { code: 'SIN_DEUDA' })

      // #796 paso 3: el cobro de UN pedido entregado hoy (camino #597, ya validado arriba con `errorCobroPedido`) es venta del
      // día, no cartera: no se le crea el `Abono` espejo. Solo con ambas banderas (sin camino de corrección por pago no se
      const sinEspejo = Boolean(pedidoId) && ocurridoAt === null && cobroDelDiaSinEspejoActivo()

      // #772: BONO es saldo a favor ya recibido, no un nuevo pago.
      // Consumirlo ANTES de escribir Pago/Abono evita acreditar dinero inexistente.
      // updateMany es atómico: ninguna transacción puede gastar más de lo disponible.
      const bonoSolicitadoCentavos = pagos.reduce(
        (suma, pago) => suma + (pago.metodo === 'BONO' ? Math.round(pago.monto * 100) : 0), 0,
      )
      if (bonoSolicitadoCentavos > 0) {
        await consumirBonoDeSaldoFavor(tx, clienteId, bonoSolicitadoCentavos / 100)
      }
      const fondos = fondosDesdePagos(pagos)
      // #1203: reparto compartido con el cobro de la entrega de oficina (mismas escrituras que antes).
      const { pagosAplicados, culminados } = await aplicarFondosAPedidos(tx, { clienteId, pedidos: preparacion.pedidos,
        fondos, offlineId: offlineId ?? null, extrasPago: oficina ? { recibidoPorId, ocurridoAt } : undefined,
        metodosPorConfirmar: preparacion.metodosPorConfirmar, sinEspejo, usuarioId: auth.user?.id })
      // #772: si parte del BONO quedó sin aplicar (otro medio cubrió primero
      // toda la deuda), no debe transformarse en crédito ni desaparecer.
      // Lanzar, no retornar: revertir TODOS los pagos y el descuento de saldo.
      if (fondos.some(f => f.metodo === 'BONO' && f.restante > 0)) {
        throw new BonoSinDeudaError()
      }
      // D.6 se conserva: el sobrante se acredita a saldo a favor. #524: ese dinero SÍ entró a la caja
      // (en su medio de pago), así que se registra como ingreso propio, por medio, para que el cierre
      // lo cuente una sola vez. Consumir el crédito después no vuelve a escribir aquí. BONO ya era
      // crédito: no entra dinero nuevo.
      // Id de la auditoría de este cobro: el ingreso del sobrante apunta a ella.
      const auditoriaId = offlineId ? idResultadoFiado(offlineId) : randomUUID()
      const sobrante = fondos.reduce((sum, f) => sum + f.restante, 0) / 100
      const saldoFavorAcreditado = await acreditarSobranteSaldoFavor(tx, { clienteId, fondos, offlineId, auditoriaId,
        usuarioId: auth.user?.id, esConsumidorFinal: isConsumidorFinalCanonical(clienteId) })
      const resultado: ResultadoCobroFiado = { referencia: offlineId ?? null, clienteId,
        clienteNombre: preparacion.clienteNombre, registradoAt: new Date().toISOString(), pagosAplicados, ...(recepcion ? { recepcion } : {}),
        ...(preparacion.grupo ? { grupo: preparacion.grupo } : {}),
        montoRecibido: monto, montoAplicado: (Math.round(monto * 100) - Math.round(sobrante * 100)) / 100, montoSobrante: sobrante, saldoFavorAcreditado,
        medios: fondos.map(f => ({ metodo: f.metodo, monto: f.monto, montoAplicado: f.aplicado / 100,
          saldoFavor: f.restante / 100, confirmacion: f.aplicado > 0 ? datosConfirmacionInicial(f.metodo, preparacion.metodosPorConfirmar).confirmacion : null })) }
      await logAudit({ id: auditoriaId, entidad: 'Pedido', registroId: clienteId,
        accion: 'UPDATE', usuarioId: auth.user?.id, datos: { operacion: 'COBRO_FIADO_V2', huella, resultado,
          monto, pagos, pagosAplicados, saldoFavorAcreditado,
          ...(oficina ? { recibioDinero, repartidorId: recibidoPorId, fechaRecepcion: ocurridoAt?.toISOString() ?? null } : {}) } }, tx)
      return { resultado, culminados }
    })
    if (outcome instanceof Response) return outcome
    const { resultado, culminados } = outcome
    if (!resultado.deduped) {
      void publishRealtimeEvent('pago.created', clienteId).catch(() => {})
      for (const pedido of resultado.pagosAplicados) void publishRealtimeEvent('pedido.updated', pedido.pedidoId).catch(() => {})
      void notifyEvent(NotificationEventType.ABONO_APLICADO, { title: 'Abono aplicado',
        body: `Se aplicó un abono de $${resultado.montoAplicado.toLocaleString()} a ${resultado.clienteNombre}.`,
        url: `/clientes?openCliente=${clienteId}`, tag: offlineId ?? `abono-${clienteId}-${Date.now()}` }).catch(() => {})
      for (const pedido of culminados) void notifyEvent(NotificationEventType.PEDIDO_CULMINADO, {
        title: 'Pedido culminado', body: `Pedido #${pedido.numero} fue entregado y pagado en su totalidad.`,
        url: `/pedidos?openPedido=${pedido.pedidoId}`, tag: `pedido-culminado-${pedido.pedidoId}` }).catch(() => {})
    }
    return apiSuccess({ ...resultado, mensaje: resultado.deduped ? 'Pago ya registrado; se conserva el resultado original.' : 'Pago registrado.' })
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error, auth.user?.role)
    if (rechazoCliente) return rechazoCliente
    if (esPedidoTrasladado(error)) return apiError(MENSAJE_PEDIDO_TRASLADADO, 409, { code: 'PEDIDO_TRASLADADO' })
    if (error instanceof BonoSinDeudaError) return apiError(error.message, 422, { code: error.code })
    if (error instanceof BonoSaldoFavorError) return apiError(error.message, error.status, { code: error.code })
    if (error instanceof EntregaOficinaError) return apiError(error.message, ESTADO_HTTP_OFICINA[error.codigo], { code: error.codigo })
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') return apiError(
      'La referencia de cobro ya existe. Consulta su estado antes de continuar.', 409, { code: 'REFERENCIA_COBRO_DISTINTA' })
    logger.error({ err: error }, 'Error pagando fiado')
    return apiError('No se pudo confirmar el resultado del registro. Conserva la referencia y consulta su estado antes de repetirlo.', 500)
  }
}
