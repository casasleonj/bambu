import { BonoManualCreacionError } from '@/lib/bono-saldo-favor'
import { clienteIdDeLectura } from '@/lib/clientes-unificacion'
import { respuestaErrorCliente } from '@/lib/clientes-error'
import { leerFiadosVigentes } from '@/lib/fiados-vigentes-db'
import { PrecioBajoMinimoError } from '@/modules/pedidos/domain/services/precio-minimo.service'
import { leerExigibles } from '@/lib/entregas-exigibles-db'
import { leerActoresFiados, puedeVerActoresFiados, type ActoresFiado } from '@/lib/fiados-actores'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { mapRegaloPedidoError } from '@/modules/pedidos/presentation/regalo-pedido-http'
import { mapPrecioNoResueltoError } from '@/modules/pedidos/presentation/precio-no-resuelto-http'
import { Prisma } from '@prisma/client'
import * as Sentry from '@sentry/nextjs'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { hayPrecioManual, leerPermisoPrecios, respuestaSinPermisoPrecio, marcarPreciosManualesAutorizados } from '@/lib/permiso-precios'
import { PedidoCreateSchema } from '@/lib/validators'
import { getPaginationParams, buildPaginationResponse } from '@/lib/pagination'
import { getTodayString, rangoFechasBogota, startOfDayBogota } from '@/lib/dates'
import { normalizeCanalFilter } from '@/lib/pedido-canal'
import { ROLES } from '@/lib/constants'
import { canReadFacturas } from '@/lib/permissions'
import { getAnonymousClientDisplayName } from '@/lib/cliente-canonical'
import { respuestaRecogidaBotellon } from '@/lib/recogida-botellon-http'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import {
  crearPedidoUseCase,
  listarPedidosUseCase,
} from '@/modules/pedidos'
import { findPedidosHoyEnRiesgoIds } from '@/lib/pedidos-sin-asignar'
import { logAudit } from '@/lib/audit'
import { publishRealtimeEvent } from '@/lib/realtime'
import { notifyEvent } from '@/lib/notifications/notify-event'
import { NotificationEventType } from '@/lib/notifications/event-types'
import { pickCoords } from '@/lib/geo/pedido-coords'
import { guardarUbicacionDestino, type ResultadoGuardarUbicacion } from '@/lib/geo/guardar-ubicacion-destino'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { cargarEmbarquesLista, camposEmbarqueLista } from '@/lib/embarque-lista'
import { gestionAdminSinEmbarqueActiva } from '@/lib/gestion-admin'
import { fiadoTrasladoActivado } from '@/lib/fiado-traslado-prisma'
import { EntregaOficinaError, ESTADO_HTTP_OFICINA } from '@/modules/pedidos/domain/services/entrega-oficina.errors'

const puedeTrasladar = (rol?: string): boolean => rol === 'ADMIN' || rol === 'ASISTENTE'

// #1325: tope de 60 s. Una petición normal tarda menos de 15 s; si algo la
// deja esperando, falla al minuto en vez de dejar Pedidos cargando 5 minutos.
export const maxDuration = 60

export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const { searchParams } = new URL(request.url)
  const pagination = getPaginationParams(searchParams)
  const session = authResult as { user?: { id?: string; role?: string } }

  // Mi Ruta tiene un DTO propio; la consulta administrativa incluye datos de
  // clientes, cartera y facturas que no son parte de esa función del conductor.
  if (session.user?.role === ROLES.REPARTIDOR) return apiError('No tiene permisos', 403)

  try {
    const { prisma } = await import('@/lib/prisma')
    const desde = searchParams.get('desde')
    const hasta = searchParams.get('hasta')
    const all = searchParams.get('all')
    const clienteSolicitado = searchParams.get('clienteId')
    const clienteFilter = clienteSolicitado ? await clienteIdDeLectura(prisma, clienteSolicitado) : null
    const estadoEntregaFilter = searchParams.getAll('estadoEntrega')
    const estadoPagoFilter = searchParams.getAll('estadoPago')
    const origenFilter = searchParams.getAll('origen')
    // G6: filtro por `canal`; acepta el param legacy `?tipo=ENVIO|PUNTO`.
    const canalFilter = normalizeCanalFilter([...searchParams.getAll('canal'), ...searchParams.getAll('tipo')])
    const scopeFilter = searchParams.get('scope')
    const scoped = scopeFilter === 'fiados' || scopeFilter === 'alertas'
    // Fase 8 F8-i — faceta "Solo habituales": solo pedidos que SON realmente
    // recurrentes (`origen='RECURRENTE'`). Misma autoridad que el SSR
    // (`pedidos/page.tsx`) y el dominio (`PrismaPedidoRepository.buildWhere`).
    const conRecurrenciaFilter = searchParams.get('conRecurrencia') === 'true'
    // "Sin asignar de días anteriores" — ver src/lib/pedidos-sin-asignar.ts.
    // Mi Ruta no consume el listado administrativo.
    const atrasadosMode = !scoped && searchParams.get('atrasados') === 'true'
    // "En riesgo de hoy" — ver findPedidosHoyEnRiesgoIds en pedidos-sin-asignar.ts.
    // Mismo motivo que atrasadosMode: no aplica a REPARTIDOR.
    const enRiesgoMode = !scoped && searchParams.get('enRiesgo') === 'true'

    // Build filter for use case
    const filter: Record<string, unknown> = {}

    if (all !== 'true') {
      // #746: `hasta` es el límite exclusivo (`lt`) del repositorio: 00:00 del día siguiente, no 23:59:59.999.
      const dateFilter = rangoFechasBogota(desde, hasta) ?? rangoFechasBogota(getTodayString(), getTodayString())!
      if (dateFilter.gte) filter.desde = dateFilter.gte
      if (dateFilter.lt) filter.hasta = dateFilter.lt
    }

    if (clienteFilter) {
      filter.clienteId = clienteFilter
    }
    if (estadoEntregaFilter.length > 0) {
      filter.estadoEntrega = estadoEntregaFilter
    }
    if (estadoPagoFilter.length > 0) {
      filter.estadoPago = estadoPagoFilter
    }
    if (origenFilter.length > 0) {
      filter.origen = origenFilter
    }
    if (canalFilter.length > 0) {
      filter.canal = canalFilter
    }
    if (scopeFilter === 'fiados' || scopeFilter === 'alertas') {
      filter.scope = scopeFilter
    }
    if (conRecurrenciaFilter) {
      filter.conRecurrencia = true
    }

    // Gana sobre cualquier estadoEntrega/desde/hasta que haya llegado por
    // URL — atrasados=true es una vista autocontenida (mismo criterio que
    // ya siguen scope=fiados/alertas), no se combina con otros filtros.
    if (atrasadosMode) {
      // FIX: incluir NO_ENTREGADO — mismo criterio que whereAtrasadosSinAsignar
      // en pedidos-sin-asignar.ts (un pedido despachado y no entregado, sin
      // reasignar, queda embarqueId:null y nunca vuelve a PENDIENTE por sí
      // solo, así que quedaba invisible en esta vista).
      filter.estadoEntrega = ['PENDIENTE', 'NO_ENTREGADO']
      filter.embarqueId = null
      filter.desde = undefined
      filter.hasta = startOfDayBogota()
    }

    // "En riesgo" no es un Prisma.PedidoWhereInput estático como atrasados
    // (depende de un cómputo de rutas/embarques/horas hábiles resuelto en
    // pedidos-sin-asignar.ts), así que se resuelve a una lista de IDs y se
    // filtra por `id: { in }`. Vista autocontenida igual que atrasadosMode:
    // gana sobre cualquier otro filtro. OJO: a diferencia de atrasadosMode,
    // NO se fuerza estadoEntrega/embarqueId aquí — findPedidosHoyEnRiesgoIds
    // puede devolver tanto PENDIENTE sin asignar como EN_RUTA sin entregar,
    // y forzar esos campos filtraría incorrectamente los EN_RUTA.
    if (enRiesgoMode) {
      const ids = await findPedidosHoyEnRiesgoIds()
      filter.id = ids
      filter.estadoEntrega = undefined
      filter.embarqueId = undefined
      filter.desde = undefined
      filter.hasta = undefined
    }

    // Cuando all=true, permitir un pageSize mayor al cap de 100 de
    // getPaginationParams (compartido con otros endpoints paginados) para
    // soportar el cache-driven UI de /pedidos. El tope duro de seguridad
    // (1000) vive en ListarPedidosUseCase, independiente de este valor.
    // BUG evitado: si all=true y NO viene pageSize explícito, NO debe caer
    // al default de paginación normal (20) — eso truncaba silenciosamente
    // a los callers preexistentes de all=true sin pageSize (fiados/alertas,
    // etc.) que antes recibían el default de 200 del use case. Se pasa
    // `undefined` en ese caso para que ListarPedidosUseCase aplique SU
    // propio default (200), preservando el comportamiento previo.
    const rawPageSizeParam = all === 'true' ? searchParams.get('pageSize') : null
    const rawPageSize = rawPageSizeParam ? parseInt(rawPageSizeParam, 10) : NaN
    const effectivePageSize = all === 'true'
      ? (Number.isFinite(rawPageSize) && rawPageSize > 0 ? rawPageSize : undefined)
      : (pagination.pageSize || 20)

    const result = await listarPedidosUseCase.execute({
      ...filter,
      page: pagination.page || 1,
      pageSize: effectivePageSize,
      all: all === 'true',
    })

    // NEGOCIO COMPATIBILITY: enrich with legacy fields
    // FIX N+1: batch-fetch clientes and negocios in two queries instead of
    // one findUnique per pedido.
    const clienteIds = [...new Set(result.pedidos.map(p => p.clienteId))]
    const negocioIds = [
      ...new Set(result.pedidos.map(p => p.negocioId).filter((id): id is string => Boolean(id))),
    ]
    const [clientes, negocios, embarquesPorId, facturas] = await Promise.all([
      prisma.cliente.findMany({
        where: { id: { in: clienteIds } },
        include: { ruta: { select: { nombre: true } } },
      }),
      negocioIds.length > 0
        ? prisma.negocio.findMany({
            where: { id: { in: negocioIds } },
            include: { ruta: { select: { nombre: true } } },
          })
        : Promise.resolve([]),
      cargarEmbarquesLista(prisma, result.pedidos.map(p => p.embarqueId)),
      scoped && canReadFacturas(session.user?.role)
        ? prisma.factura.findMany({ where: { pedidoId: { in: result.pedidos.map(p => p.id) } },
          select: { id: true, numero: true, estado: true, pedidoId: true } }) : Promise.resolve([]),
    ])
    const clienteById = new Map(clientes.map(c => [c.id, c]))
    const negocioById = new Map(negocios.map(n => [n.id, n]))
    const facturaByPedido = new Map(facturas.map(f => [f.pedidoId, f]))

    const whereDeuda = { id: { in: result.pedidos.map(p => p.id) } }
    const deuda = scopeFilter === 'fiados'
      ? await prisma.$transaction(tx => leerFiadosVigentes(tx, whereDeuda), {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        })
      : null
    // #614 F1: actores y eventos solo para Fiados; un fallo no debe ocultar la deuda.
    let actores: Map<string, ActoresFiado> | null = null
    let actoresError = false
    if (scopeFilter === 'fiados' && puedeVerActoresFiados(session.user?.role)) {
      try {
        actores = await prisma.$transaction(tx => leerActoresFiados(tx, result.pedidos.map(p => p.id)), {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000,
        })
      } catch (error) {
        actoresError = true
        logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'No se pudieron leer los actores de fiados (#614)')
      }
    }
    // #865 F3b: versión (updatedAt) que exige la ruta de traslado, e interruptor de activación. Solo Fiados.
    // También la fecha de promesa vigente, que habilita «Renovar promesa» (#865 D10).
    const filasFiados = scopeFilter === 'fiados' && puedeTrasladar(session.user?.role)
      ? await prisma.pedido.findMany({ where: whereDeuda, select: { id: true, updatedAt: true, promesaPagoFecha: true } })
      : null
    const versiones = filasFiados ? new Map(filasFiados.map(v => [v.id, v.updatedAt.toISOString()])) : null
    const promesas = filasFiados ? new Map(filasFiados.map(v => [v.id, v.promesaPagoFecha?.toISOString() ?? null])) : null
    const trasladoDisponible = versiones ? fiadoTrasladoActivado() : false
    const exigibles = deuda
      ? new Map([...deuda.porPedido].map(([id, d]) => [id, d.exigible]))
      : await leerExigibles(prisma, whereDeuda)
    const recuperacion = new Set((await prisma.pedido.findMany({
      where: { id: { in: result.pedidos.map(p => p.id) }, recuperacionEscasezAt: { not: null }, estadoEntrega: { in: ['PENDIENTE', 'NO_ENTREGADO'] } },
      select: { id: true },
    })).map(p => p.id))
    // #1392: la reserva parcial requiere identidad de las líneas; el DTO
    // comercial agrupa por producto. Solo el selector de embarques de oficina
    // solicita estas identidades, y las líneas ambiguas no son reservables.
    const incluirItemsEmbarque = searchParams.get('incluirItemsEmbarque') === 'true'
      && (session.user?.role === ROLES.ADMIN || session.user?.role === ROLES.ASISTENTE)
    const itemsPorPedido = new Map<string, Array<{ id: string; producto: string }>>()
    if (incluirItemsEmbarque && result.pedidos.length) {
      const items = await prisma.pedidoItem.findMany({
        where: { pedidoId: { in: result.pedidos.map(p => p.id) } },
        select: { id: true, pedidoId: true, producto: true },
      })
      for (const item of items) {
        const lista = itemsPorPedido.get(item.pedidoId) ?? []
        lista.push(item)
        itemsPorPedido.set(item.pedidoId, lista)
      }
    }
    const enriched = result.pedidos.map(p => {
      const cliente = clienteById.get(p.clienteId)
      const negocio = p.negocioId ? negocioById.get(p.negocioId) : undefined
      const nombreNegocio = negocio?.nombre || null
      // Dirección de texto efectiva (regla única pickDireccionTexto): el
      // snapshot propio del pedido gana sobre negocio, que gana sobre cliente.
      const direccionEfectiva = pickDireccionTexto({
        cliente,
        negocio,
        overrideDireccion: p.direccionEntrega,
        overrideBarrio: p.barrioEntrega,
      })
      const horaApertura = negocio?.horaApertura || null
      const rutaNombre = negocio?.ruta?.nombre || cliente?.ruta?.nombre
      // Coords efectivas (regla única pickCoords): destino propio del pedido →
      // negocio → cliente. (`entregaLat/Lng` ≠ `gpsLat/gpsLng`, el GPS de entrega.)
      const coordsEfectivas = pickCoords({ pedido: { lat: p.entregaLat, lng: p.entregaLng }, cliente, negocio })

      return {
        ...p,
        ...(incluirItemsEmbarque ? { items: p.items.map(i => {
          const candidatos = (itemsPorPedido.get(p.id) ?? []).filter(x => x.producto === i.producto)
          return { ...i, id: candidatos.length === 1 ? candidatos[0].id : undefined }
        }) } : {}),
        exigible: exigibles.get(p.id) ?? 0,
        prioridadRecuperacion: recuperacion.has(p.id),
        ...(versiones ? { versionTraslado: versiones.get(p.id) ?? null, trasladoDisponible, promesaPagoFecha: promesas?.get(p.id) ?? undefined } : {}),
        ...(deuda ? { corteOperativo: deuda.porPedido.get(p.id) ?? null } : {}),
        ...(scoped ? { factura: facturaByPedido.get(p.id) ?? null } : {}),
        ...(scopeFilter === 'fiados' && puedeVerActoresFiados(session.user?.role) ? { actores: actores?.get(p.id) ?? null, ...(actoresError ? { actoresError: true } : {}) } : {}),
        nombreCli: getAnonymousClientDisplayName(p.clienteId, 'short') ?? (cliente?.nombre || 'Desconocido'),
        apellidoCli: cliente?.apellido || null,
        telefonoCli: cliente?.telefono || '',
        zonaCli: direccionEfectiva.direccion,
        barrioCli: direccionEfectiva.barrio,
        nombreNegocioCli: nombreNegocio,
        horaAperturaCli: horaApertura,
        rutaNombre,
        // ubicación PROPIA del pedido (editable); lat/lng son las efectivas.
        entregaLat: p.entregaLat == null ? null : Number(p.entregaLat),
        entregaLng: p.entregaLng == null ? null : Number(p.entregaLng),
        lat: coordsEfectivas?.lat ?? null,
        lng: coordsEfectivas?.lng ?? null,
        ...camposEmbarqueLista(p.embarqueId, embarquesPorId),
        fecha: p.fecha,
      }
    })

    return apiSuccess(
      pagination.all
        ? { pedidos: enriched, total: result.total }
        : buildPaginationResponse(enriched, result.total, pagination.page!, pagination.pageSize!)
    )
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching pedidos:')
    return apiError('Error cargando pedidos')
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const body = await request.json()
    const parsed = PedidoCreateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError('Datos invalidos', 400, { formErrors: [formatZodError(parsed.error)] })
    }

    if (parsed.data.entregaNoAntesDe && !parsed.data.fechaEntrega) {
      return apiError('Datos invalidos', 400, { formErrors: ['La hora acordada necesita una fecha prometida.'] })
    }

    const {
      clienteId,
      negocioId,
      items,
      productos,
      obs,
      fechaEntrega,
      entregaNoAntesDe,
      canal,
      preciosManuales,
      clienteNuevo,
      actualizarCliente,
      direccionEntrega,
      barrioEntrega,
      entregaLat,
      entregaLng,
      origen,
      entregado,
      pedidoOrigenId,
      offlineId,
      excepcionId,
      vendidoPorId,
      promesaPagoFecha,
    } = parsed.data

    // ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: el toggle "entregar después" de la
    // venta rápida solo se respeta con el flag activo; sin él, se ignora y la
    // venta rápida fuerza ENTREGADO como siempre.
    // `entregado: true` (venta de PUNTO pagada en el mostrador) se respeta
    // siempre: no es "entrega posterior", es el comportamiento base.
    const entregadoInput =
      entregado === true
        ? true
        : process.env.NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR === 'true' ? entregado : undefined

    // #1057: un precio a mano solo lo pone quien tiene el permiso (se lee de la base, no de la sesión).
    const registraPrecioManual = hayPrecioManual(items, preciosManuales)
    const permisoPrecio = registraPrecioManual ? await leerPermisoPrecios(authResult.user?.id) : null
    if (registraPrecioManual && !permisoPrecio?.manual) {
      return respuestaSinPermisoPrecio()
    }

    const pagosData = parsed.data.pagos || []

    // TEMPORAL-SIN-EMBARQUE(#535): «venta en ruta». Solo el ADMIN y solo con la gestión
    // directa encendida (mismo interruptor que la entrega de oficina, #472).
    if (vendidoPorId) {
      if ((authResult.user as { role?: string } | undefined)?.role !== ROLES.ADMIN) {
        return apiError('Solo el administrador puede registrar una venta en ruta.', 403, { code: 'SOLO_ADMIN' })
      }
      if (!(await gestionAdminSinEmbarqueActiva())) {
        return apiError('Esta función está desactivada por ahora. Consulta con el administrador del sistema.', 403, { code: 'FUNCION_DESACTIVADA' })
      }
    }

    // FIX F-N10: el dedup por offlineId se movió al CrearPedidoUseCase
    // (dentro del lock 'PEDIDO'). Antes este check estaba aquí, pero
    // dos requests idénticos (mismo offlineId) podían ambos pasar el
    // check (findUnique retorna null porque el primero no había
    // commiteado), ambos entrar al use case, y el segundo chocaba con
    // la unique constraint de Pedido.offlineId → P2002 → 500.
    //
    // Ahora: el use case corre el check DENTRO del lock. Si el pedido
    // ya existe, retorna { deduped: true } sin hacer trabajo.

    // Normalize items (support both new items[] and legacy productos{})
    const itemsInput = items && items.length > 0
      ? items.filter((i: { cantidad: number }) => i.cantidad > 0).map(i => ({
          producto: i.producto as import('@/shared/domain').ProductCode,
          cantidad: i.cantidad,
          precioManual: i.precioManual,
          cantidadRegalo: i.cantidadRegalo,
          motivoRegalo: i.motivoRegalo,
        }))
      : productos
        ? [
            { producto: 'PACA_AGUA' as const, cantidad: productos.pacaAgua || 0, precioManual: preciosManuales?.['PACA_AGUA'] },
            { producto: 'PACA_HIELO' as const, cantidad: productos.pacaHielo || 0, precioManual: preciosManuales?.['PACA_HIELO'] },
            { producto: 'BOTELLON' as const, cantidad: productos.botellon || 0, precioManual: preciosManuales?.['BOTELLON'] },
            { producto: 'BOLSA_AGUA' as const, cantidad: productos.bolsaAgua || 0, precioManual: preciosManuales?.['BOLSA_AGUA'] },
            { producto: 'BOLSA_HIELO' as const, cantidad: productos.bolsaHielo || 0, precioManual: preciosManuales?.['BOLSA_HIELO'] },
          ].filter(i => i.cantidad > 0)
        : []

    if (itemsInput.length === 0) {
      return apiError('Agrega al menos un producto', 400)
    }

    const result = await crearPedidoUseCase.execute({
      clienteId,
      negocioId,
      canal: (canal || 'DOMICILIO') as import('@/modules/pedidos/domain/types').Canal,
      origen: origen as import('@/modules/pedidos/domain/types').OrigenPedido | undefined,
      items: itemsInput,
      precioEsperado: parsed.data.precioEsperado,
      preciosEsperados: parsed.data.preciosEsperados,
      pagos: pagosData.map((p: { metodo: string; monto: number }) => ({
        metodo: p.metodo as import('@/modules/pedidos/domain/types').MetodoPago,
        monto: p.monto,
      })),
      obs,
      fechaEntrega: fechaEntrega ? new Date(fechaEntrega) : undefined,
      entregaNoAntesDe: entregaNoAntesDe || undefined,
      recogerBotellon: parsed.data.recogerBotellon === true,
      entregado: entregadoInput,
      pedidoOrigenId,
      offlineId,
      excepcionId,
      vendidoPorId,
      promesaPagoFecha: promesaPagoFecha ? startOfDayBogota(promesaPagoFecha) : undefined,
      clienteNuevo: clienteNuevo ? {
        nombre: clienteNuevo.nombre,
        apellido: clienteNuevo.apellido,
        telefono: clienteNuevo.telefono,
        direccion: clienteNuevo.direccion,
        barrio: clienteNuevo.barrio,
        fuente: clienteNuevo.fuente,
      } : undefined,
      actualizarCliente: actualizarCliente ? {
        direccion: actualizarCliente.direccion,
        barrio: actualizarCliente.barrio,
      } : undefined,
      direccionEntrega,
      barrioEntrega,
      entregaLat: entregaLat ?? undefined,
      entregaLng: entregaLng ?? undefined,
      createdById: authResult.user?.id ?? undefined,
      createdByRole: authResult.user?.role ?? undefined,
      puedeAutorizarPrecioBajoMinimo: permisoPrecio?.excepcionMinimo === true,
    })

    // #1057: el precio a mano lo puso alguien con permiso (ya verificado arriba): queda autorizado.
    if (registraPrecioManual && !result.deduped) {
      await marcarPreciosManualesAutorizados(result.pedido.id, (authResult.user as { id: string }).id)
    }

    if (!result.deduped) {
      // #408: si el usuario confirmó una advertencia de venta repetida, queda en la auditoría del pedido.
      if (parsed.data.ventaRepetidaConfirmada === true) {
        logAudit({
          entidad: 'Pedido',
          registroId: result.pedido.id,
          accion: 'UPDATE',
          datos: { evento: 'VENTA_REPETIDA_CONFIRMADA', numero: result.pedido.numero },
          usuarioId: authResult.user?.id,
        }).catch(() => {})
      }
      publishRealtimeEvent('pedido.created', result.pedido.id).catch(() => {})
      // Push notification for new pedido (replaces SSE for off-tab users).
      // Fire-and-forget: never block the request on push delivery.
      void notifyEvent(NotificationEventType.PEDIDO_CREADO, {
        title: 'Pedido nuevo',
        body: `Se creó un pedido nuevo.`,
        url: `/pedidos?openPedido=${result.pedido.id}`,
        tag: `pedido-${result.pedido.id}`,
      })

      // G5.1: "fiado" = queda saldo pendiente. Un pedido ANTICIPADO (pagado
      // completo, entrega posterior) NO es fiado.
      if (Number(result.pedido.saldo) > 0) {
        void notifyEvent(NotificationEventType.FIADO_GENERADO, {
          title: 'Fiado generado',
          body: `Pedido #${result.pedido.numero} quedó fiado (pendiente de pago).`,
          url: `/pedidos?openPedido=${result.pedido.id}`,
          tag: `fiado-${result.pedido.id}`,
        })
      }
    }

    // #426: guardar la ubicación del pedido como ubicación de la tienda o del cliente. Es un efecto APARTE y
    // best-effort: si falla, la venta ya está guardada y solo se informa que la ubicación no se guardó.
    let ubicacionGuardada: ResultadoGuardarUbicacion | { resultado: 'ERROR' } | undefined
    if (!result.deduped && parsed.data.guardarUbicacion) {
      try {
        ubicacionGuardada = await guardarUbicacionDestino({
          clienteId: result.pedido.clienteId,
          negocioId: parsed.data.negocioId,
          lat: parsed.data.entregaLat,
          lng: parsed.data.entregaLng,
          reemplazar: parsed.data.guardarUbicacion.reemplazar,
          pedidoId: result.pedido.id,
          usuarioId: authResult.user?.id,
        })
      } catch (err) {
        logger.error({ err: err instanceof Error ? err.message : 'Unknown', pedidoId: result.pedido.id }, 'No se pudo guardar la ubicación del pedido (#426)')
        ubicacionGuardada = { resultado: 'ERROR' }
      }
    }

    // FIX M4-OFFLINE: devolver 200 + deduped=true cuando el pedido ya existía
    // (reintento offline). Antes siempre devolvía 201, rompiendo el contrato
    // offline-first con los hooks que esperan 200 para dedup.
    return apiSuccess({ pedido: result.pedido, deduped: result.deduped, ...(ubicacionGuardada ? { ubicacionGuardada } : {}),
      // #1243: reparto del dinero recibido entre fiados anteriores y este pedido (aviso «Venta guardada»).
      ...(result.cobroFiadosAnteriores ? { cobroFiadosAnteriores: result.cobroFiadosAnteriores } : {}) }, result.deduped ? 200 : 201)
  } catch (error) {
    if (error instanceof BonoManualCreacionError) return apiError(error.message, error.status, { code: error.code })
    const rechazo = respuestaErrorCliente(error, authResult.user?.role)
    if (rechazo) return rechazo
    if (error instanceof Error && error.message === 'PRECIO_CAMBIO_CONFIRMACION') {
      return apiError('El precio cambió antes de guardar. Revisa el total actualizado e inténtalo de nuevo.', 409, { code: 'PRECIO_CAMBIO_CONFIRMACION' })
    }
    if (error instanceof PrecioBajoMinimoError) {
      return apiError('Hay precios por debajo del mínimo de venta. Corrige el precio para guardar el pedido.', 422, {
        code: 'PRECIO_BAJO_MINIMO',
        violaciones: error.violaciones,
      })
    }
    const sinPrecio = await mapPrecioNoResueltoError(error, 'pedido')
    if (sinPrecio) return apiError(sinPrecio.message, sinPrecio.status, { code: sinPrecio.code, productos: sinPrecio.productos })
    const regaloError = mapRegaloPedidoError(error)
    if (regaloError) return apiError(regaloError.message, regaloError.status, { code: regaloError.code })
    Sentry.captureException(error, {
      extra: { route: 'POST /api/pedidos' },
    })

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        return apiError('Datos duplicados. Verificá que no estés creando el mismo pedido dos veces.', 409)
      }
      if (error.code === 'P2003') {
        return apiError('Referencia inválida. Algun cliente o negocio no existe.', 400)
      }
      if (error.code === 'P2022') {
        return apiError('Error de base de datos: columna no encontrada. Contactá a soporte.', 500)
      }
      logger.error({ err: error.message, code: error.code }, 'Error creating pedido (Prisma):')
      return apiError('Error de base de datos. Contactá a soporte.', 500, { code: error.code })
    }

    if (error instanceof EntregaOficinaError) {
      return apiError(`${error.codigo}: ${error.message}`, ESTADO_HTTP_OFICINA[error.codigo], { code: error.codigo })
    }

    if (error instanceof Error) {
      if (error.message === 'PEDIDO_ORIGEN_IDENTIDAD_INVALIDA') {
        return apiError('El cliente, negocio o canal no coincide con el pedido de origen. Vuelve a abrir la nueva demanda.', 422, { code: 'PEDIDO_ORIGEN_IDENTIDAD_INVALIDA' })
      }
      if (error.message === 'CLIENTE_NOT_FOUND') return apiError('Cliente no encontrado', 404)
      if (error.message.startsWith('CLIENTE_DEBE:')) return apiError(error.message.replace('CLIENTE_DEBE: ', ''), 400)
      if (error.message === 'DEUDOR_REQUERIDO') {
        return apiError('La venta deja saldo pendiente: registra el pago completo o identifica al cliente que queda debiendo.', 422, { code: 'DEUDOR_REQUERIDO' })
      }
      if (error.message === 'SIN_PRODUCTOS') return apiError('Agrega al menos un producto', 400)
      if (error.message === 'PEDIDO_ORIGEN_NOT_FOUND') return apiError('El pedido de origen no existe', 404)
      if (error.message === 'EXCEPCION_CREDITO_YA_CONSUMIDA') return apiError('La excepción de crédito ya fue utilizada por otro pedido', 409)
      if (error.name === 'EntregaInsuficienteError') {
        return apiError('Necesitamos información para localizar el domicilio: una dirección escrita o una ubicación.', 422, { code: 'ENTREGA_INSUFICIENTE' })
      }
      if (error.name === 'UbicacionEntregaInvalidaError') {
        return apiError('La ubicación del domicilio debe traer latitud y longitud válidas.', 422, { code: 'UBICACION_ENTREGA_INVALIDA' })
      }
      if (error.name === 'UbicacionSoloDomicilioError') {
        return apiError('La ubicación de destino solo aplica a pedidos a domicilio.', 422, { code: 'UBICACION_SOLO_DOMICILIO' })
      }
      const recogida = respuestaRecogidaBotellon(error)
      if (recogida) return recogida
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error creating pedido:')
    return apiError('Error creando pedido')
  }
}
