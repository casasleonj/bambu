import { createHash } from 'node:crypto'
import { construirReservaParcial, leerReservaParcial, ReservaParcialError, type ReservaParcial } from '@/modules/embarques/domain/services/reserva-parcial.service'
import { prepararDespachoJornada, OtroEmbarqueEnRutaError } from '@/modules/embarques/domain/services/despacho-jornada.service'
import { bloquearTrabajadoresRepartoTx, exigirTrabajadorAptoReparto, TrabajadorNoAptoRepartoError } from '@/lib/trabajador-reparto'
import { ajustarCargaAbierta, CargaBodegaError } from '@/modules/embarques/domain/services/carga-bodega.service'
import { conPedidosYEmbarque, CompromisoFisicoError, exigirCompromisoFisico, exigirDespachoFisico, leerCapacidadComprometida } from '@/modules/embarques/domain/services/compromiso-fisico.service'
import { exigirSinBotellonEnPunto, respuestaBotellonEnPunto } from '@/lib/botellon-en-punto'
import { cargarCasosEmbarque } from '@/lib/embarque-casos'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole, requireOwnership } from '@/lib/auth-check'
import { EmbarqueUpdateSchema } from '@/lib/validators'
import { logAudit } from '@/lib/audit'
import { calcularPacasEmbarque, calcularPesoEmbarque, calcularPesoDesdeCarga, pedidoParaCompromisoMision, pedidosParaCompromisoPendiente, esEstadoAsignableEmbarque, ESTADOS_ASIGNABLES_EMBARQUE, getCapacidadInfo, mismaCargaFisica, type CargaSnapshot } from '@/lib/embarque-capacidad'
import { withAdvisoryLock } from '@/lib/locks'
import { emptyStock, bloquearStockBodegaTx, getStockDisponible, evaluarStock } from '@/lib/stock'
import { Carga } from '@/modules/embarques/domain/value-objects/Carga'
import { EmbarqueValidationService } from '@/modules/embarques/domain/services/embarque-validation.service'
import { ROLES, type Role } from '@/lib/constants'
import { userCan } from '@/lib/permissions'
import { leerConResumenFisico } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import { publishRealtimeEvent } from '@/lib/realtime'
import { sendPushToUser } from '@/lib/push'
import { leerAvisosCobroPendiente } from '@/lib/fiados-anteriores-db'
import { isConsumidorFinalCanonical } from '@/lib/cliente-canonical'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { construirCatalogoBarrios } from '@/lib/barrios/grupo-barrio'
import { fuenteTextoBarrioCanonico, resolverGrupoBarrioEmbarque } from '@/lib/barrios/agrupacion-embarque'
import { mapsLinkParaCompartirPedido } from '@/lib/geo/pedido-coords'
import { enrichPedidosWithNegocio } from '@/lib/embarque-pedido-enrich'
import { getConfigInt, getConfigBool } from '@/lib/config'
import { leerMiRuta } from '@/lib/mi-ruta-servidor'
import { horaDelDiaBogota } from '@/lib/dates'
import { MAX_UNIDADES } from '@/modules/embarques/domain/services/embarque-validation.service'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const { id } = await params
  const session = authResult as { user?: { id?: string; role?: string } }
  if (session.user?.role === ROLES.REPARTIDOR) {
    try {
      const preciosOcultos = await getConfigBool('BLOQUEAR_PRECIOS_REPARTIDOR', false)
      const ruta = session.user.id && await leerMiRuta(session.user.id, preciosOcultos, id)
      if (!ruta) return apiError('Forbidden', 403)
      const response = apiSuccess({ embarque: ruta.embarque, preciosOcultos })
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    } catch {
      return apiError('Error', 500)
    }
  }
  const hasAccess = await requireOwnership('embarque', id, { id: session.user?.id || '', role: session.user?.role })
    if (!hasAccess) return apiError('Forbidden', 403)
  try {
    const { searchParams } = new URL(request.url)
    const full = searchParams.get('full') === 'true'
    const detalleOficina = full && userCan(session.user?.role as Role | undefined, 'view:embarques')
    const gastosParaCierre = full && (session.user?.role === 'ADMIN' || session.user?.role === 'ASISTENTE')
    const leerDetalle = (db: Prisma.TransactionClient) => db.embarque.findUnique({
      where: { id },
      include: {
        trabajador: true,
        ruta: true,
        pedidos: {
          ...(full ? {} : { take: 50 }),
          select: {
            id: true,
            numero: true,
            estado: true,
            estadoEntrega: true,
            estadoPago: true,
            origen: true,
            total: true,
            totalPagado: true,
            saldo: true,
            cPacaAguaPed: true,
            cPacaHieloPed: true,
            cBotellonFabPed: true,
            cBotellonDomPed: true,
            cBolsaAguaPed: true,
            cBolsaHieloPed: true,
            cPacaAguaEnt: true,
            cPacaHieloEnt: true,
            cBotellonFabEnt: true,
            cBotellonDomEnt: true,
            cBolsaAguaEnt: true,
            cBolsaHieloEnt: true,
            // #353: solo los pedidos con recogida marcada muestran «Botellón por recoger».
            recogerBotellon: true,
            // Precios congelados del pedido: el cierre los usa como precio real
            // por defecto (#436). Sin ellos llegaban en 0 y el total salía $0.
            precioPacaAgua: true,
            precioPacaHielo: true,
            precioBotellonFab: true,
            precioBotellonDom: true,
            precioBolsaAgua: true,
            precioBolsaHielo: true,
            negocioId: true,
            ...(full ? { embarqueId: true, reservaParcialEmbarque: true } : {}),
            ...(full
              ? {
                  items: {
                    select: {
                      id: true,
                      producto: true,
                      cantPedido: true,
                      cantEntrega: true,
                      cantRegaloPedido: true,
                      cantRegaloEntrega: true,
                      precio: true,
                      subtotal: true,
                    },
                  },
                }
              : {}),
            ...(detalleOficina || gastosParaCierre ? {
              createdAt: true, fechaEntrega: true, entregaNoAntesDe: true,
              direccionEntrega: true, barrioEntrega: true, entregaLat: true, entregaLng: true,
              negocio: { select: { direccion: true, barrio: true, lat: true, lng: true, linkUbicacion: true, ...(detalleOficina ? { barrioCanonico: { select: { id: true, nombre: true } } } : {}) } },
            } : {}),
            ...(gastosParaCierre ? {
              occurredAt: true, capturedAt: true,
              createdBy: { select: { nombre: true, apellido: true, rol: true } },
              pagos: { select: { id: true, metodo: true, monto: true, confirmacion: true } },
            } : {}),
            cliente: { select: { id: true, nombre: true, apellido: true, barrio: true, telefono: true, direccion: true, lat: true, lng: true, linkUbicacion: true,
              ...(detalleOficina ? { barrioCanonico: { select: { id: true, nombre: true } } } : {}),
            } },
          },
          orderBy: { numero: 'asc' },
        },
        productos: true,
        ...(gastosParaCierre ? { gastos: { where: { anuladoAt: null }, select: { id: true, categoria: true, descripcion: true, monto: true, metodoPago: true }, orderBy: { createdAt: 'asc' } } } : {}),
      },
    })
    const vistaOperativa = full && searchParams.get('resumenFisico') === 'true' &&
      userCan(session.user?.role as Role | undefined, 'view:embarques')
    const lectura = vistaOperativa
      ? await leerConResumenFisico(prisma, leerDetalle, fila => fila ? [fila.id] : [])
      : { value: await leerDetalle(prisma), resumenes: null }
    const embarqueRaw = lectura.value
    if (!embarqueRaw) return apiError('Not found', 404)
    const pedidosEnriquecidos = await enrichPedidosWithNegocio(embarqueRaw.pedidos)
    const consultaAvisos = gastosParaCierre
      ? leerAvisosCobroPendiente(pedidosEnriquecidos, prisma, true).then(snapshot => ({ snapshot, error:false })).catch(error => {
        logger.warn({err:error}, 'No se pudieron verificar cobros pendientes del embarque (#1332)')
        return {snapshot:null,error:true}
      })
      : Promise.resolve(null)
    const [deudas, casos, avisos, barrios] = await Promise.all([
      prisma.deudaTrabajador.findMany({
        where: { embarqueId: id },
        select: { id: true, montoOriginal: true, montoPendiente: true, tipo: true, descripcion: true },
        orderBy: { createdAt: 'desc' },
      }),
      // #1319: sin esto, el refresco del detalle borraba los casos abiertos y el historial.
      cargarCasosEmbarque(prisma, id),
      consultaAvisos,
      detalleOficina ? prisma.barrio.findMany({
        select: { id: true, nombre: true, nombreNormalizado: true, aliases: { select: { textoNormalizado: true } } },
      }) : Promise.resolve([]),
    ])
    const catalogo = construirCatalogoBarrios(barrios)
    const embarque = {
      ...embarqueRaw,
      ...(lectura.resumenes ? { resumenFisico: lectura.resumenes.get(id) ?? null } : {}),
      pedidos: pedidosEnriquecidos.map((p) => {
        const { negocio, direccionEntrega, barrioEntrega, entregaLat, entregaLng, ...resto } = p
        const clienteDestino = fuenteTextoBarrioCanonico(p.cliente)
        const negocioDestino = negocio ? fuenteTextoBarrioCanonico(negocio) : undefined
        const direccion = pickDireccionTexto({ cliente:clienteDestino, negocio:negocioDestino, overrideDireccion:direccionEntrega, overrideBarrio:barrioEntrega })
        const guardada = pickDireccionTexto({ cliente:clienteDestino, negocio:negocioDestino })
        const normalizar = (v: string | null | undefined) => (v ?? '').trim().toLowerCase()
        const mapa = mapsLinkParaCompartirPedido({
          pedido:{lat:entregaLat,lng:entregaLng}, cliente:clienteDestino, negocio:negocioDestino,
          destinoDistintoSinPin: (Boolean(p.negocioId) && !negocio) ||
            normalizar(direccion.direccion)!==normalizar(guardada.direccion) ||
            normalizar(direccion.barrio)!==normalizar(guardada.barrio),
        })
        return {
          ...resto,
          ...(detalleOficina ? {
            grupoBarrio: resolverGrupoBarrioEmbarque({
              clienteId: p.clienteId, origen: p.origen, cliente: p.cliente, negocio,
              overrideDireccion: direccionEntrega, overrideBarrio: barrioEntrega,
            }, catalogo),
            direccionTexto: direccion.direccion,
            barrioTexto: direccion.barrio,
            linkUbicacionEfectivo: mapa,
          } : {}),
          ...(gastosParaCierre ? {
            barrioCli:direccion.barrio,
            ubicacionEntregaUrl:mapa,
            fiadosAnteriores:avisos?.snapshot?.avisos.get(p.id),
            fiadoVigente:avisos?.snapshot?.fiadosPropios.get(p.id),
            fiadosConsultaError:avisos?.error && !isConsumidorFinalCanonical(p.clienteId),
          } : {}),
          precioPacaAgua: Number(p.precioPacaAgua),
          precioPacaHielo: Number(p.precioPacaHielo),
          precioBotellonFab: Number(p.precioBotellonFab),
          precioBotellonDom: Number(p.precioBotellonDom),
          precioBolsaAgua: Number(p.precioBolsaAgua),
          precioBolsaHielo: Number(p.precioBolsaHielo),
          total: Number(p.total),
          totalPagado: Number(p.totalPagado),
          saldo: Number(p.saldo),
        }
      }),
      deudas: deudas.map((d) => ({
        id: d.id,
        montoOriginal: Number(d.montoOriginal),
        montoPendiente: Number(d.montoPendiente),
        tipo: d.tipo,
        descripcion: d.descripcion,
      })),
      responsibilityCases: casos.responsibilityCases,
      casosResueltos: casos.casosResueltos,
    }
    return apiSuccess({ embarque })
  } catch (_error) {
    return apiError('Error', 500)
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  const session = authResult as { user?: { id?: string; role?: string } }
  const ownerId=request.headers?.get('X-Bambu-Owner-Id')
  if(ownerId&&ownerId!==session.user?.id)return apiError('Inicia sesión como el autor de esta asignación pendiente.',403)
  const hasAccess = await requireOwnership('embarque', id, { id: session.user?.id || '', role: session.user?.role })
  if (!hasAccess) return apiError('Forbidden', 403)
  try {
    const body = await request.json()
    const parsed = EmbarqueUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { pedidoIds, reservasParciales, reservaOperacionId, obs, estado, horaLlegada, horaSalida, trabajadorId, rutaId, tipoMoto, baseDinero, carga: cargaSolicitada, offlineId, ...rest } = parsed.data

    // Prevent closing via PUT — must use cierre flow (validación estática, no necesita lock)
    if (estado === 'CERRADO') {
      return apiError('Use el flujo de cierre de ruta para cerrar embarques', 400)
    }

    const maxUnidades = await getConfigInt('MAX_UNIDADES_EMBARQUE', MAX_UNIDADES)

    // FIX F-N12: TODOS los checks de estado, carga, trabajador, pedidoIds
    // se movieron DENTRO del lock EMBARQUE. Antes se hacían con
    // prisma.* (cliente global) FUERA del lock, lo que causaba TOCTOU:
    //
    // T0: Admin A lee currentEmbarque (productos=[], pedidos=[]).
    //     Valida carga de 50 unidades OK (total=50).
    // T1: Admin B añade 30 pedidos al embarque.
    // T2: Admin A entra al lock, persiste carga de 50 unidades.
    // T3: Total real: 80 unidades > 70 → excede límite operativo.
    //
    // Ahora: re-leer y re-validar DENTRO del lock usando tx.*. Si los
    // datos cambiaron entre la lectura externa y la interna, los
    // checks se ejecutan con datos frescos.
    //
    // El dedup por offlineId también se mueve adentro (antes línea 70-81):
    // si dos requests idénticos llegan, el primero persiste el offlineId,
    // el segundo lo lee dentro del lock y retorna deduped: true.
    const embarque = await conPedidosYEmbarque(id, pedidoIds ?? [], async (tx) => {
      // Re-leer current embarque DENTRO del lock
      const currentEmbarque = await tx.embarque.findUnique({
        where: { id },
        include: { trabajador: true, productos: true },
      })
      if (!currentEmbarque) throw new Error('EMBARQUE_NOT_FOUND')

      // #1392: la asignación parcial tiene su propia referencia permanente.
      // La de alta/despacho puede cambiar, por lo que no alcanza para evitar
      // repetir una asignación ya liberada al conciliar o entregar.
      const registroReserva = reservaOperacionId ? `${id}:${reservaOperacionId}` : null
      const huellaReserva = registroReserva ? createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex') : null
      if (registroReserva) {
        const previo = await tx.historial.findFirst({ where: {
          entidad: 'ReservaParcialEmbarque', registroId: registroReserva, accion: 'ASIGNAR',
        }, select: { datos: true } })
        if (previo) {
          if (previo.datos !== huellaReserva) throw new ReservaParcialError('RESERVA_OBSOLETA')
          return {
            deduped: true as const, embarque: { ...currentEmbarque, totalPacas: 0, pesoKg: 0,
              capacidadKg: currentEmbarque.trabajador.capacidadKg || 500,
              capacidadInfo: { excedeUnidades: false, excedePeso: false } },
          }
        }
      }

      // Offline-first: dedup legado (la referencia del alta no deduplica reservas).
      if (!registroReserva && offlineId && currentEmbarque.offlineId === offlineId) {
        // Una repetición nunca vuelve a asignar mercancía después de liberar el pedido.
        // La clave ya aplicada conserva el resultado original.
        return {
          deduped: true as const,
          embarque: {
            ...currentEmbarque,
            totalPacas: 0,
            pesoKg: 0,
            capacidadKg: currentEmbarque.trabajador.capacidadKg || 500,
            capacidadInfo: { excedeUnidades: false, excedePeso: false },
          },
        }
      }

      // Enforce field restrictions by state
      // FIX H3-3: un embarque CERRADO o CANCELADO es inmutable.
      // En estado ABIERTO se permite cualquier campo editable.
      // En estado EN_RUTA solo se permite asignar/quitar pedidos (pedidoIds)
      // para dar flexibilidad operativa sin comprometer datos contables.
      // El único flujo válido para cerrar es POST /api/embarques/[id]/cerrar.
      if (currentEmbarque.estado === 'CERRADO' || currentEmbarque.estado === 'CANCELADO') {
        throw new Error(`EMBARQUE_DESPACHADO_INMUTABLE:${currentEmbarque.estado}`)
      }
      if (currentEmbarque.estado === 'EN_RUTA') {
        const allowedInRuta = ['pedidoIds', 'reservasParciales', 'reservaOperacionId', 'offlineId']
        const allFields = Object.keys(parsed.data) as Array<keyof typeof parsed.data>
        const forbiddenFields = allFields.filter(
          (field) => parsed.data[field] !== undefined && !allowedInRuta.includes(field as string)
        )
        if (forbiddenFields.length > 0) {
          throw new Error(`FORBIDDEN_FIELDS_EN_RUTA:${forbiddenFields.join(',')}`)
        }
      }

      // El formulario antiguo reenvía toda la carga incluso al editar una nota.
      // No registrar un movimiento ni exigir nueva habilitación si no hay cambio físico.
      const cargaActualLineas = currentEmbarque.productos.length ? currentEmbarque.productos : [
        { producto: 'PACA_AGUA', cargadas: currentEmbarque.pacasAgua },
        { producto: 'PACA_HIELO', cargadas: currentEmbarque.pacasHielo },
      ]
      const carga = cargaSolicitada && mismaCargaFisica(cargaActualLineas, cargaSolicitada) ? undefined : cargaSolicitada

      // #474: validar el conductor nuevo bajo el mismo lock de la asignación.
      // No invalidar un histórico ni impedir cerrar una misión ya despachada.
      const cambiaTrabajador = !!trabajadorId && trabajadorId !== currentEmbarque.trabajadorId
      const requiereTrabajadorApto = cambiaTrabajador || (estado === 'EN_RUTA' && currentEmbarque.estado === 'ABIERTO') ||
        (!!carga?.length && currentEmbarque.estado === 'ABIERTO')
      const targetId = trabajadorId || currentEmbarque.trabajadorId
      if (requiereTrabajadorApto) await bloquearTrabajadoresRepartoTx(tx, [targetId])
      const targetTrabajador = requiereTrabajadorApto
        ? await tx.trabajador.findUnique({ where: { id: targetId } })
        : currentEmbarque.trabajador
      if (!targetTrabajador) throw new Error('TRABAJADOR_NOT_FOUND')
      if (cambiaTrabajador || (estado === 'EN_RUTA' && currentEmbarque.estado === 'ABIERTO'))
        exigirTrabajadorAptoReparto(targetTrabajador)
      // Al cambiar el vehículo sin editar carga, la capacidad real también debe alcanzar.
      if (cambiaTrabajador && !carga?.length) {
        const cargaActual = emptyStock()
        for (const p of currentEmbarque.productos) if (p.producto in cargaActual)
          cargaActual[p.producto as keyof typeof cargaActual] = p.cargadas
        if (!currentEmbarque.productos.length) {
          cargaActual.PACA_AGUA = currentEmbarque.pacasAgua
          cargaActual.PACA_HIELO = currentEmbarque.pacasHielo
        }
        const peso = calcularPesoDesdeCarga(cargaActual)
        if (peso > targetTrabajador.capacidadKg * 1.1) throw new Error(`PESO_EXCEDIDO:${peso.toFixed(0)}:${targetTrabajador.capacidadKg}`)
      }

      // Validate carga if it's being updated (only for ABIERTO)
      if (carga && currentEmbarque.estado === 'ABIERTO' && carga.length > 0) {
        const cargaSnapshot: CargaSnapshot = emptyStock() as CargaSnapshot
        for (const item of carga) {
          const key = item.producto as keyof typeof cargaSnapshot
          if (key in cargaSnapshot) {
            cargaSnapshot[key] = item.cargadas
          }
        }

        const totalUnidades = Object.values(cargaSnapshot).reduce((s, v) => s + v, 0)
        if (totalUnidades > maxUnidades) {
          throw new Error(`MAX_UNIDADES:${totalUnidades}:${maxUnidades}`)
        }

        // No inventar una capacidad de 500 kg cuando la configuración es inválida.
        exigirTrabajadorAptoReparto(targetTrabajador)
        const capacidadKg = targetTrabajador.capacidadKg
        const pesoKg = calcularPesoDesdeCarga(cargaSnapshot)
        if (pesoKg > capacidadKg * 1.1) {
          throw new Error(`PESO_EXCEDIDO:${pesoKg.toFixed(0)}:${capacidadKg}`)
        }

        // Solo la carga adicional sale de bodega: la carga previa ya se descontó.
        await bloquearStockBodegaTx(tx)
        const stockResult = await getStockDisponible(tx)
        const delta = emptyStock()
        for (const key of Object.keys(delta) as Array<keyof typeof delta>) {
          const anterior = currentEmbarque.productos.find(p => p.producto === key)?.cargadas ?? 0
          delta[key] = Math.max(0, cargaSnapshot[key] - anterior)
        }
        const aumenta = Object.values(delta).some(n => n > 0)
        if (aumenta) {
          // Sin estimado, el tope histórico se aplica al total físico de la
          // misión (no a cada edición). Una reducción pura no exige stock.
          const validacion = new EmbarqueValidationService().validarStock(
            new Carga(stockResult.tieneEstimado ? delta : cargaSnapshot),
            stockResult.tieneEstimado ? { ...stockResult.stock } : null,
          )
          if (!validacion.valid) throw new Error('STOCK_INSUFFICIENT: ' + validacion.errors.join('; '))
        }
        const stockEval = await evaluarStock(stockResult.tieneEstimado ? delta : cargaSnapshot, stockResult)

        if (aumenta && stockEval.hasDeficit && !stockResult.tieneEstimado) {
          const MAX_OVERRIDE_PCT = 0.5
          const HARD_CAP_SIN_ESTIMADO = 30
          for (const key of ['PACA_AGUA', 'PACA_HIELO'] as const) {
            const disponible = stockEval.disponible[key]
            const maxAllowed = disponible > 0
              ? Math.floor(disponible * (1 + MAX_OVERRIDE_PCT))
              : HARD_CAP_SIN_ESTIMADO
            if (cargaSnapshot[key] > maxAllowed) {
              throw new Error(`STOCK_EXCEDIDO:${key}:${maxAllowed}`)
            }
          }
        }
      }

      const nuevasReservas = new Map<string, ReservaParcial>()
      // Validate pedido assignment — check total units don't exceed 70
      if (pedidoIds && Array.isArray(pedidoIds) && pedidoIds.length > 0) {
        const pedidosActuales = await tx.pedido.findMany({
          where: { embarqueId: id },
          include: { items: true },
        })
        const unidadesActuales = calcularPacasEmbarque(pedidosParaCompromisoPendiente(pedidosActuales))

        const nuevosPedidos = await tx.pedido.findMany({
          where: { id: { in: pedidoIds } },
          include: { items: true },
        })
        // #353: el botellón en punto no sale en un embarque; se rechaza la selección completa.
        exigirSinBotellonEnPunto(nuevosPedidos)
        const yaAsignados = new Set(pedidosActuales.map(p => p.id))
        // Un reintento del mismo embarque conserva su estado. Una solicitud
        // antigua o manipulada no puede volver a abrir un pedido cancelado,
        // anulado o entregado que ya quedó sin embarque (#429/#452).
        const noDisponibles = [...new Set(pedidoIds)].filter(pid => {
          const p = nuevosPedidos.find(n => n.id === pid)
          return !p || (p.embarqueId === null && !esEstadoAsignableEmbarque(p.estadoEntrega))
        })
        if (noDisponibles.length) throw new Error(`PEDIDOS_NO_DISPONIBLES:${noDisponibles.join(',')}`)
        for (const seleccion of reservasParciales ?? []) {
          const p = nuevosPedidos.find(n => n.id === seleccion.pedidoId)
          // No editar un compromiso ya existente por medio de un retry: exige
          // selección nueva y evidencia actual; el replay exacto sí es inocuo.
          if (!p || (p.embarqueId && p.embarqueId !== id) ||
              new Set(p.items.map(i => i.producto)).size !== p.items.length)
            throw new ReservaParcialError('RESERVA_INVALIDA')
          if (p.embarqueId === id) {
            const anterior = leerReservaParcial(p.reservaParcialEmbarque)
            if (!anterior || anterior.lineas.length !== seleccion.items.length ||
                anterior.lineas.some(l => {
                  const item = p.items.find(i => i.id === l.itemId)
                  const solicitado = seleccion.items.find(i => i.itemId === l.itemId)
                  return !item || !solicitado ||
                    l.limiteEntrega !== item.cantEntrega + solicitado.cantidad ||
                    l.limiteRegaloEntrega !== item.cantRegaloEntrega + solicitado.regalo
                })) throw new ReservaParcialError('RESERVA_OBSOLETA')
            continue
          }
          nuevasReservas.set(p.id, construirReservaParcial(id, p.items, seleccion.items))
        }
        const unidadesNuevas = calcularPacasEmbarque(nuevosPedidos.filter(p => !yaAsignados.has(p.id)).map(p =>
          pedidoParaCompromisoMision({ ...p, embarqueId: id, reservaParcialEmbarque: nuevasReservas.get(p.id) ?? null })))

        const totalUnidades = unidadesActuales + unidadesNuevas
        if (totalUnidades > maxUnidades) {
          throw new Error(`MAX_UNIDADES_ASIGNACION:${totalUnidades}:${unidadesActuales}:${unidadesNuevas}:${maxUnidades}`)
        }
      }

      const capacidadAntes = carga || pedidoIds?.length ? await leerCapacidadComprometida(tx,id) : null
      let cambioCarga = false
      let cantidadAsignada = 0
      // Handle carga update: preservar la carga inicial y registrar su ajuste.
      if (carga && currentEmbarque.estado === 'ABIERTO') {
        const actorId=(authResult.user as {id?:string}|undefined)?.id ?? ''
        cambioCarga=await ajustarCargaAbierta(tx,id,currentEmbarque.productos,carga,actorId,targetTrabajador.capacidadKg)
        await tx.embarqueProducto.deleteMany({ where: { embarqueId: id } })
        if (carga.length > 0) {
          await tx.embarqueProducto.createMany({
            data: carga.map(item => ({
              embarqueId: id,
              producto: item.producto,
              cargadas: item.cargadas,
            })),
          })
        }
      }

      // Build update data
      const updateData: Record<string, unknown> = { ...rest }
      if (obs !== undefined) updateData.obs = obs
      if (estado) updateData.estado = estado
      if (horaLlegada) updateData.horaLlegada = new Date(horaLlegada)
      if (horaSalida) {
        // QA de #1313: el modal manda «HH:MM»; se arma con el día del embarque en Bogotá.
        const salida = horaDelDiaBogota(horaSalida, currentEmbarque.fecha)
        if (!salida) throw new Error('HORA_SALIDA_INVALIDA')
        updateData.horaSalida = salida
      }
      if (trabajadorId) updateData.trabajadorId = trabajadorId
      if (rutaId !== undefined) updateData.rutaId = rutaId
      if (tipoMoto !== undefined) updateData.tipoMoto = tipoMoto
      if (baseDinero !== undefined) updateData.baseDinero = baseDinero
      // Persistir offlineId para dedup en retries (offline-first)
      if (offlineId) updateData.offlineId = offlineId

      // Assign pedidos if provided
      if (pedidoIds && Array.isArray(pedidoIds) && pedidoIds.length > 0) {
        // FIX F-N22 (hallazgo 9): race entre embarques distintos.
        // El lock 'EMBARQUE' se adquiere por embarque individual, no
        // global. Dos admins editando embarques DIFERENTES (E1 y E2)
        // podían asignar los mismos pedidos:
        //   T0: Admin A edita E1 con pedidoIds=[P1,P2,P3]
        //   T0: Admin B edita E2 con pedidoIds=[P1,P2]
        //   T1: A entra al lock EMBARQUE(E1), updateMany con where:
        //       { id: { in: [P1,P2,P3] }, embarqueId: null }.
        //       Toma P1,P2,P3 si tienen embarqueId=null. Commit.
        //   T2: B entra al lock EMBARQUE(E2) (diferente ID, no espera).
        //       updateMany con where: { id: { in: [P1,P2] }, embarqueId: null }.
        //       Si A ya commiteó, P1,P2 ya no tienen embarqueId=null,
        //       updateMany count=0, B no recibe error.
        //   Resultado: asignación inconsistente. A pidió 3 pedidos, solo
        //   0 se asignaron a E1 (porque P1,P2,P3 ya estaban en E1 de
        //   la primera tx). B tampoco los tiene.
        //
        // Ahora: detectar el race y devolver 409 con los pedidos
        // que NO se pudieron asignar.
        const assignResult = await tx.pedido.updateMany({
          where: { id: { in: pedidoIds }, embarqueId: null, estadoEntrega: { in: [...ESTADOS_ASIGNABLES_EMBARQUE] } },
          data: { embarqueId: id, estado: 'EN_RUTA', estadoEntrega: 'EN_RUTA' },
        })

        cantidadAsignada = assignResult.count
        for (const [pedidoId, reserva] of nuevasReservas) {
          const resultado = await tx.pedido.updateMany({
            where: { id: pedidoId, embarqueId: id },
            data: { reservaParcialEmbarque: reserva as unknown as Prisma.InputJsonValue },
          })
          if (resultado.count !== 1) throw new ReservaParcialError('RESERVA_OBSOLETA')
          await tx.historial.create({ data: {
            entidad: 'Pedido', registroId: pedidoId, accion: 'RESERVA_PARCIAL_EMBARQUE',
            datos: JSON.stringify(reserva), usuarioId: session.user?.id ?? null,
          } })
        }
        if (assignResult.count < pedidoIds.length) {
          // Algunos pedidos ya estaban asignados. Identificarlos.
          const asignados = await tx.pedido.findMany({
            where: { id: { in: pedidoIds } },
            select: { id: true, embarqueId: true },
          })
          const noAsignados = asignados
            .filter((p: { id: string; embarqueId: string | null }) => p.embarqueId !== id)
            .map((p: { id: string; embarqueId: string | null }) => p.id)
          // Los que ya estaban en ESTE embarque (reintento de la misma asignación)
          // no son conflicto: solo falla si alguno está en otro embarque (#433).
          if (noAsignados.length > 0) {
            throw new Error(`PEDIDOS_YA_ASIGNADOS:${noAsignados.length}:${noAsignados.join(',')}`)
          }
        }

        // FIX BAMBU-LOG-009: invalidar el orden de visita optimizado —
        // agregar pedidos aquí dejaba `ordenVisita` desactualizado (no
        // los incluía), y la navegación de Maps del repartidor los
        // omitía en silencio. Ver mismo fix en /api/pedidos/[id]/enviar.
        updateData.ordenVisita = Prisma.DbNull
        updateData.optimizadoEn = null
      }

      if (estado === 'EN_RUTA' && currentEmbarque.estado === 'ABIERTO') {
        await exigirDespachoFisico(tx, id)
        Object.assign(updateData, await prepararDespachoJornada(tx, id, targetId))
      } else if (cambioCarga || cantidadAsignada > 0)
        await exigirCompromisoFisico(tx, id, currentEmbarque.estado, capacidadAntes)
      if (registroReserva && huellaReserva) await tx.historial.create({ data: {
        entidad: 'ReservaParcialEmbarque', registroId: registroReserva, accion: 'ASIGNAR',
        datos: huellaReserva, usuarioId: session.user?.id ?? null,
      } })
      const updated = await tx.embarque.update({
        where: { id },
        data: updateData,
        include: {
          trabajador: true,
          ruta: { select: { id: true, nombre: true } },
          pedidos: { include: { cliente: true, items: true } },
          productos: true,
        },
      })

      // estadoAntes (el estado ANTES de este update) es lo que decide si
      // corresponde avisar al repartidor de "se modificó tu ruta ya
      // despachada" — usar el estado DESPUÉS del update sería ambiguo:
      // un embarque que pasa de ABIERTO a EN_RUTA en este mismo request
      // (despacho inicial con pedidos incluidos) también terminaría con
      // estado EN_RUTA, pero ese caso ya tiene su propio aviso correcto
      // vía /api/embarques/[id]/enviar — no es una "modificación a una
      // ruta ya en curso".
      return { ...updated, estadoAntes: currentEmbarque.estado }
    }, estado === 'EN_RUTA')

    // Manejar el caso deduped: retorna el embarque pre-construido dentro del lock
    if ('deduped' in embarque && embarque.deduped) {
      logAudit({
        entidad: 'Embarque',
        registroId: embarque.embarque.id,
        accion: 'UPDATE',
        datos: { numero: embarque.embarque.numero, estado: embarque.embarque.estado, deduped: true },
        usuarioId: (authResult.user as { id?: string } | undefined)?.id,
      })
      return apiSuccess({ deduped: true, embarque: embarque.embarque })
    }

    // Caso normal: el lock retorna un embarque actualizado
    const { estadoAntes, ...embarqueActualizado } = embarque
    const totalPacas = calcularPacasEmbarque(embarqueActualizado.pedidos)
    const pesoKg = calcularPesoEmbarque(embarqueActualizado.pedidos)
    const capacidadKg = embarqueActualizado.trabajador.capacidadKg || 500
    const capacidadInfo = getCapacidadInfo(totalPacas, pesoKg, capacidadKg)

    const serialized = JSON.parse(JSON.stringify({
      ...embarqueActualizado,
      totalPacas,
      pesoKg,
      capacidadKg,
      capacidadInfo,
    }))

    logAudit({
      entidad: 'Embarque',
      registroId: serialized.id,
      accion: 'UPDATE',
      datos: { numero: serialized.numero, estado: serialized.estado },
      usuarioId: (authResult.user as { id?: string } | undefined)?.id,
    })

    publishRealtimeEvent('embarque.updated', serialized.id).catch(() => {})
    if (pedidoIds && Array.isArray(pedidoIds) && pedidoIds.length > 0) {
      pedidoIds.forEach((pedidoId: string) => {
        publishRealtimeEvent('pedido.updated', pedidoId).catch(() => {})
      })

      // Push al repartidor asignado SOLO si el embarque YA estaba
      // EN_RUTA antes de este request (modificación a una ruta en
      // curso) — no en el despacho inicial, que ya avisa vía /enviar.
      if (estadoAntes === 'EN_RUTA') {
        const repartidorUserId = embarqueActualizado.trabajador?.userId
        if (repartidorUserId) {
          void sendPushToUser(repartidorUserId, {
            title: 'Pedido agregado a tu ruta',
            body: `Se ${pedidoIds.length === 1 ? 'agregó un pedido' : `agregaron ${pedidoIds.length} pedidos`} al embarque #${embarqueActualizado.numero} en ruta.`,
            url: '/repartidor',
            tag: `embarque-ruta-modificado-${serialized.id}`,
          })
        }
      }
    }

    return apiSuccess({ embarque: serialized })
  } catch (error) {
    if (error instanceof OtroEmbarqueEnRutaError) return apiError(error.message, 400)
    if (error instanceof CargaBodegaError) return apiError(error.message, 409, { code: error.code })
    if (error instanceof CompromisoFisicoError) return apiError(error.message,409,{code:error.code})
    if (error instanceof ReservaParcialError) return apiError(error.code==='RESERVA_OBSOLETA'?'La asignación parcial de uno de los pedidos cambió o no se puede verificar. Actualiza el embarque antes de continuar.':'Revisa las cantidades seleccionadas del pedido y vuelve a intentarlo.', 409, { code: error.code })
    const enPunto = respuestaBotellonEnPunto(error)
    if (enPunto) return enPunto
    // Mapear errores thrown desde dentro del lock a HTTP responses
    if (error instanceof Error) {
      const msg = error.message
      if (msg.startsWith('EMBARQUE_DESPACHADO_INMUTABLE:')) {
        // FIX H3-3: embarque despachado (EN_RUTA o CERRADO) es inmutable.
        // El único flujo para cerrar es POST /api/embarques/[id]/cerrar.
        return apiError(
          'Embarque despachado es inmutable. No se puede modificar. ' +
            'Use POST /api/embarques/[id]/cerrar para cerrar.',
          409,
        )
      }
      if (msg === 'EMBARQUE_NOT_FOUND') return apiError('Embarque no encontrado', 404)
      if (error instanceof TrabajadorNoAptoRepartoError) return apiError(error.message, 400, { code: error.code })
      if (msg === 'TRABAJADOR_NOT_FOUND') return apiError('Trabajador no encontrado', 400)
      if (msg.startsWith('MAX_UNIDADES:')) {
        const [, totalUnidades, limite] = msg.split(':')
        return apiError(`Excede máximo de ${limite} unidades: ${totalUnidades}`, 400)
      }
      if (msg.startsWith('MAX_UNIDADES_ASIGNACION:')) {
        const [, totalUnidades, , , limite] = msg.split(':')
        return apiError(`Excede máximo de ${limite} unidades: ${totalUnidades}`, 400)
      }
      if (msg.startsWith('PESO_EXCEDIDO:')) {
        const [, peso, cap] = msg.split(':')
        return apiError(`Peso excede capacidad del repartidor (${peso}kg > ${cap}kg)`, 400)
      }
      if (msg === 'HORA_SALIDA_INVALIDA') return apiError('Hora de salida inválida: usa el formato HH:MM', 400)
      if (msg.startsWith('STOCK_INSUFFICIENT: ')) return apiError(msg.slice('STOCK_INSUFFICIENT: '.length), 409)
      if (msg.startsWith('STOCK_EXCEDIDO:')) {
        const [, key, max] = msg.split(':')
        return apiError(`${key} excede límite de stock (${max} máximo)`, 400)
      }
      if (msg.startsWith('FORBIDDEN_FIELDS:')) {
        const [, fields, estado] = msg.split(':')
        return apiError(`No se pueden editar estos campos en estado ${estado}: ${fields}`, 400)
      }
      if (msg.startsWith('FORBIDDEN_FIELDS_EN_RUTA:')) {
        const [, fields] = msg.split(':')
        return apiError(`No se pueden editar estos campos en estado EN_RUTA: ${fields}`, 400)
      }
      if (msg.startsWith('PEDIDOS_NO_DISPONIBLES:')) {
        return apiError('Hay pedidos que ya no están pendientes de entrega. Actualiza la lista antes de asignar.', 409, { code: 'PEDIDOS_NO_DISPONIBLES' })
      }
      if (msg.startsWith('PEDIDOS_YA_ASIGNADOS:')) {
        const [, count, ids] = msg.split(':')
        return apiError(
          `${count} pedido(s) ya estaban asignados a otro embarque: ${ids}. Recarga y vuelve a intentar.`,
          409
        )
      }
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error updating embarque:')
    return apiError(`Error actualizando embarque: ${error instanceof Error ? error.message : 'desconocido'}`, 500)
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params

  // Offline-first: leer offlineId del body (opcional, para dedup)
  let offlineId: string | undefined
  try {
    const body = await request.json().catch(() => ({}))
    if (body && typeof body === 'object' && 'offlineId' in body) {
      offlineId = (body as { offlineId?: string }).offlineId
    }
  } catch {
    // body vacío es válido
  }

  try {
    const result = await withAdvisoryLock('EMBARQUE_CARGA', id, async (tx) => {
      const embarque = await tx.embarque.findUnique({
        where: { id },
        include: { pedidos: { select: { id: true } } },
      })

      if (!embarque) {
        throw new Error('EMBARQUE_NOT_FOUND')
      }

      // Offline-first: dedup — si el embarque ya está CANCELADO, devolver OK
      // (idempotente, no se re-asignan pedidos a PENDIENTE).
      if (embarque.estado === 'CANCELADO') {
        return { deduped: true as const, embarque, id: embarque.id, numero: embarque.numero }
      }

      // Solo embarques ABIERTOS pueden cancelarse. EN_RUTA/CERRADO ya tienen
      // pedidos entregados o cierre contable; cancelarlos corrompería estado.
      if (embarque.estado !== 'ABIERTO') {
        throw new Error('EMBARQUE_NO_CANCELABLE')
      }

      // Unassign pedidos that have not been delivered yet. ENTREGADO pedidos
      // must keep their state; resetting them would corrupt delivery history.
      if (embarque.pedidos.length > 0) {
        await tx.pedido.updateMany({
          where: { embarqueId: id, estadoEntrega: { not: 'ENTREGADO' } },
          data: { embarqueId: null, estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE' },
        })
      }

      // Soft-delete by marking as CANCELADO
      const updated = await tx.embarque.update({
        where: { id },
        data: { estado: 'CANCELADO', offlineId: offlineId || embarque.offlineId },
      })

      return { ...updated, pedidoIds: embarque.pedidos.map((p: { id: string }) => p.id) }
    })

    // Antes de tipar el callback de withAdvisoryLock, el path deduped
    // (embarque ya CANCELADO) devolvía { deduped: true, embarque } SIN
    // id/numero top-level -- registroId/numero quedaban undefined en el
    // audit log de ese path sin que tsc lo detectara, oculto por el
    // `tx: any` original. El callback ahora siempre incluye id/numero
    // top-level en ambos paths de retorno.
    logAudit({
      entidad: 'Embarque',
      registroId: result.id,
      accion: 'DELETE',
      datos: { numero: result.numero, estado: 'CANCELADO', deduped: 'deduped' in result ? result.deduped : false },
      usuarioId: (authResult.user as { id?: string } | undefined)?.id,
    })

    if ('deduped' in result && result.deduped) {
      return apiSuccess({ deduped: true, embarque: result.embarque })
    }

    publishRealtimeEvent('embarque.deleted', id).catch(() => {})
    if ('pedidoIds' in result && Array.isArray(result.pedidoIds)) {
      result.pedidoIds.forEach((pedidoId: string) => {
        publishRealtimeEvent('pedido.updated', pedidoId).catch(() => {})
      })
    }

    return apiSuccess({})
  } catch (error) {
    if (error instanceof Error && error.message === 'EMBARQUE_NOT_FOUND') {
      return apiError('Embarque no encontrado', 404)
    }
    if (error instanceof Error && error.message === 'EMBARQUE_NO_CANCELABLE') {
      return apiError('Solo se pueden cancelar embarques abiertos', 400)
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error canceling embarque:')
    return apiError('Error al cancelar embarque', 500)
  }
}
