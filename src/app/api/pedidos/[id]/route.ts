import { leerHistorialFactura } from '@/lib/factura-historial-pagos-db'
import { leerReaplicacionesFactura865 } from '@/lib/factura-reaplicaciones-865-db'
import { proyectarVistaConciliada865 } from '@/lib/factura-reaplicaciones-vista-865'
import { esConciliacion865Protegida, MENSAJE_CONCILIACION_865_PROTEGIDA, CONCILIACION_865_PROTEGIDA } from '@/lib/fiado-conciliacion-guardas-865'
import { CompromisoFisicoError } from '@/modules/embarques/domain/services/compromiso-fisico.service'
import { respuestaRecogidaBotellon } from '@/lib/recogida-botellon-http'
import { formatZodError } from '@/lib/utils'
import { AnulacionProtegidaError } from '@/lib/anulacion-comision'
import { PrecioBajoMinimoError } from '@/modules/pedidos/domain/services/precio-minimo.service'
import { mapPrecioNoResueltoError } from '@/modules/pedidos/presentation/precio-no-resuelto-http'
import { NextRequest } from 'next/server'
import { mapRegaloPedidoError } from '@/modules/pedidos/presentation/regalo-pedido-http'
import { Prisma } from '@prisma/client'
import { leerExigibles } from '@/lib/entregas-exigibles-db'
import { requireAuth, requireRole, requireOwnership } from '@/lib/auth-check'
import { hayPrecioManual, hayCambioDePrecioManual, leerPermisoPrecios, respuestaSinPermisoPrecio, marcarPreciosManualesAutorizados } from '@/lib/permiso-precios'
import { PedidoUpdateSchema } from '@/lib/validators'
import { logAudit } from '@/lib/audit'
import { ROLES } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import {
  actualizarPedidoUseCase,
  anularPedidoUseCase,
  cancelarPedidoUseCase,
} from '@/modules/pedidos'
import { PedidoId } from '@/modules/pedidos/domain/value-objects/PedidoId'
import { PedidoDTOMapper } from '@/modules/pedidos/application/dto/PedidoDTOMapper'
import { publishRealtimeEvent } from '@/lib/realtime'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { mapsLinkParaCompartirPedido } from '@/lib/geo/pedido-coords'
import { clasificarCamposPut } from '@/lib/pedido-put-contrato'
import { resolverTramoVolumen, type TramoConfig } from '@/lib/tramo-volumen'
import {
  EdicionEconomicaN2Error,
  EdicionNoPersistidaError,
  LineasDuplicadasError,
  OperacionEspecializadaError,
  PedidoCerradoError,
  TotalMenorAPagadoError,
} from '@/modules/pedidos/domain/services/pedido-edicion.errors'
import { esPedidoTrasladado, MENSAJE_PEDIDO_TRASLADADO } from '@/lib/pedido-trasladado'

function getUserFromSession(authResult: unknown) {
  return { id: (authResult as { user?: { id?: string } })?.user?.id || '', role: (authResult as { user?: { role?: string } })?.user?.role }
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  // El detalle administrativo trae facturas, pagos y ficha completa. Mi Ruta
  // solo usa su DTO de embarque y el endpoint de deuda exigible autorizado.
  if (authResult.user?.role === ROLES.REPARTIDOR) return apiError('No tiene permisos', 403)
  const { id } = await params
  const hasAccess = await requireOwnership('pedido', id, getUserFromSession(authResult))
  if (!hasAccess) return apiError('Forbidden', 403)
  try {
    // Detail read includes factura lazily. This projection is specific to
    // Prisma and is therefore implemented in PrismaPedidoRepository.
    const { PrismaPedidoRepository } = await import('@/modules/pedidos/infrastructure/repositories/PrismaPedidoRepository')
    const { prisma } = await import('@/lib/prisma')
    const repo = new PrismaPedidoRepository()
    const { found, exigible, pagosDetalleRows, pagosAplicados } = await prisma.$transaction(async tx => {
      const [found, exigibles, pagosDetalleRows] = await Promise.all([
        repo.findByIdWithFactura(PedidoId.from(id), tx),
        leerExigibles(tx, { id }),
        tx.pago.findMany({ where: { pedidoId: id }, orderBy: { createdAt: 'asc' },
          select: {
            id: true, metodo: true, monto: true, createdAt: true, confirmacion: true,
            // #617: fecha efectiva (cuándo se cobró), si viene de una regularización y el rastro de sus correcciones de fecha.
            ocurridoAt: true, regularizacionId: true,
            correccionesFecha: {
              orderBy: { corregidoAt: 'desc' },
              select: { id: true, fechaAnterior: true, fechaNueva: true, motivo: true, corregidoAt: true, corregidoPor: { select: { nombre: true } } },
            },
          } }),
      ])
      let pagosAplicados: ReturnType<typeof proyectarVistaConciliada865> = { estado: 'NO_APLICA' }
      if (found?.factura) {
        try {
          const facturaId = found.factura.id
          const evento = await tx.fiadoConciliacion.findFirst({
            where: { OR: [{ facturaOrigenId: facturaId }, { facturaDestinoId: facturaId }] }, select: { id: true },
          })
          if (evento) {
            const historial = await leerHistorialFactura(tx, facturaId, id)
            const lectura = await leerReaplicacionesFactura865(tx, facturaId, historial, Math.round(found.pedido.totalPagado.toDecimal() * 100))
            pagosAplicados = proyectarVistaConciliada865(lectura, historial, 'DOCUMENTO_CLIENTE')
          }
        } catch {
          // Una lectura incierta no autoriza a presentar los recibos físicos
          // originales como si fueran los pagos aplicados al pedido.
          pagosAplicados = { estado: 'REVISAR' }
        }
      }
      return { found, exigible: exigibles.get(id) ?? 0, pagosDetalleRows, pagosAplicados }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 })
    if (!found) return apiError('Not found', 404)

    // Enrich detail response with cliente/negocio legacy fields so the modal
    // shows the owner name consistently with the list endpoint.
    const [cliente, negocio] = await Promise.all([
      prisma.cliente.findUnique({
        where: { id: found.pedido.clienteId },
        include: { ruta: { select: { nombre: true } } },
      }),
      found.pedido.negocioId
        ? prisma.negocio.findUnique({
            where: { id: found.pedido.negocioId },
            include: { ruta: { select: { nombre: true } } },
          })
        : Promise.resolve(null),
    ])

    const nombreNegocio = negocio?.nombre || null
    const horaApertura = negocio?.horaApertura || null
    const rutaNombre = negocio?.ruta?.nombre || cliente?.ruta?.nombre

    // Fase 4b — datos de la capa 2 del peek (blueprint §9.2). Solo lectura.
    const selfRow = await prisma.pedido.findUnique({
      where: { id },
      select: {
        pedidoOrigenId: true, estadoEntrega: true, fechaEntrega: true, fotoEntrega: true, gpsLat: true, gpsLng: true,
        createdBy: { select: { nombre: true } },
      },
    })
    // P1-1 PR B (#379): detalle de pagos (hora y estado de confirmación) para la
    // pantalla de detalle. Solo lectura; el resumen `pagos` del DTO no cambia.
    const pagosDetalle = pagosDetalleRows.map((p) => ({
      id: p.id,
      metodo: p.metodo,
      monto: Number(p.monto),
      fecha: p.createdAt.toISOString(),
      confirmacion: p.confirmacion,
      // #617: `fecha` sigue siendo el REGISTRO (concilia la caja); `ocurridoAt` es cuándo se cobró de verdad (null = el registro).
      ocurridoAt: p.ocurridoAt ? p.ocurridoAt.toISOString() : null,
      regularizado: p.regularizacionId !== null,
      correccionesFecha: p.correccionesFecha.map((c) => ({
        id: c.id,
        fechaAnterior: c.fechaAnterior.toISOString(),
        fechaNueva: c.fechaNueva.toISOString(),
        motivo: c.motivo,
        corregidoAt: c.corregidoAt.toISOString(),
        corregidoPor: c.corregidoPor.nombre,
      })),
    }))
    const pedidoOrigenId = selfRow?.pedidoOrigenId ?? null
    // Fase 8 F8-0 — "pedido habitual" del contexto (Q4: negocio si hay
    // negocioId, si no cliente). Solo lectura.
    const recurrenciaWhere = found.pedido.negocioId
      ? { negocioId: found.pedido.negocioId }
      : { clienteId: found.pedido.clienteId }
    const [obligacion, vinculados, casosAbiertos, plantilla] = await Promise.all([
      prisma.obligacionPendiente.findUnique({
        where: { pedidoId: id },
        include: {
          actividades: {
            select: { id: true, tipo: true, cantidad: true, cantidadCumplida: true, estado: true, modo: true, embarqueId: true },
          },
        },
      }),
      prisma.pedido.findMany({
        where: {
          OR: [{ pedidoOrigenId: id }, ...(pedidoOrigenId ? [{ id: pedidoOrigenId }] : [])],
        },
        select: { id: true, numero: true, pedidoOrigenId: true, total: true, estadoEntrega: true },
      }),
      prisma.caso.findMany({
        where: { pedidoId: id, status: { in: ['ABIERTO', 'EN_PROCESO'] } },
        select: { id: true, alertaTipo: true, severidad: true, status: true, createdAt: true },
      }),
      prisma.plantillaRecurrente.findFirst({
        where: recurrenciaWhere,
        select: {
          id: true, cadaNDias: true, canal: true, activo: true, proxGeneracion: true,
          productos: { select: { producto: true, cantidad: true } },
        },
      }),
    ])
    const recurrencia = plantilla
      ? {
          id: plantilla.id,
          cadaNDias: plantilla.cadaNDias,
          canal: plantilla.canal,
          activo: plantilla.activo,
          proximaFecha: plantilla.proxGeneracion ? plantilla.proxGeneracion.toISOString() : null,
          productos: plantilla.productos,
        }
      : null

    let embarqueResumen: { id: string; numeroDia: number; estado: string; repartidor: string | null; horaSalida: string | null } | null = null
    if (found.pedido.embarqueId) {
      const e = await prisma.embarque.findUnique({
        where: { id: found.pedido.embarqueId },
        select: { id: true, numeroDia: true, estado: true, horaSalida: true, trabajador: { select: { nombre: true } } },
      })
      if (e) {
        embarqueResumen = {
          id: e.id, numeroDia: e.numeroDia, estado: e.estado,
          repartidor: e.trabajador?.nombre ?? null,
          horaSalida: e.horaSalida ? e.horaSalida.toISOString() : null,
        }
      }
    }

    const pedidosVinculados = vinculados
      .filter((p) => p.id !== id)
      .map((p) => ({
        id: p.id,
        numero: p.numero,
        rol: (p.pedidoOrigenId === id ? 'demanda' : 'origen') as 'demanda' | 'origen',
        total: Number(p.total),
        estadoEntrega: p.estadoEntrega,
      }))

    // Fase 7-ii — evidencia de entrega (dato propio del Pedido, §6.2). Solo
    // si ya se entregó; sin queries nuevas (los campos vienen en `selfRow`).
    const entregaResumen =
      selfRow?.estadoEntrega === 'ENTREGADO' &&
      (selfRow.fechaEntrega || selfRow.fotoEntrega || selfRow.gpsLat != null || selfRow.gpsLng != null)
        ? {
            fecha: selfRow.fechaEntrega ? selfRow.fechaEntrega.toISOString() : null,
            gpsLat: selfRow.gpsLat != null ? Number(selfRow.gpsLat) : null,
            gpsLng: selfRow.gpsLng != null ? Number(selfRow.gpsLng) : null,
            fotoUrl: selfRow.fotoEntrega ?? null,
          }
        : null

    const pendienteN2 = obligacion
      ? {
          id: obligacion.id,
          producto: obligacion.producto,
          remanente: obligacion.cantidadOriginal - obligacion.cantidadCumplida,
          estado: obligacion.estado,
          actividades: obligacion.actividades,
        }
      : null

    const dto = PedidoDTOMapper.toResumen(found.pedido, { factura: found.factura })
    // P1-1 PR B (#379): marca antifraude de precio manual (autorizado por un admin).
    const autorizacionRows = await prisma.pedidoItem.findMany({
      where: { pedidoId: id },
      select: { producto: true, autorizadoPorAdmin: true },
    })
    const autorizadoPorProducto = new Map(autorizacionRows.map((r) => [r.producto, r.autorizadoPorAdmin]))
    // Tramo de volumen de las líneas con origen `volumen` (se reconstruye con la
    // tabla vigente; solo se informa si su precio coincide con el guardado).
    const productosVolumen = [...new Set(dto.items.filter((i) => i.precioOrigen === 'volumen').map((i) => i.producto))]
    const tramosPorProducto = new Map<string, { tramos: TramoConfig[]; sobreCosto: number }>()
    if (productosVolumen.length > 0) {
      const filas = await prisma.precioVolumen.findMany({
        where: { activo: true, producto: { codigo: { in: productosVolumen } } },
        select: {
          cantMin: true, cantMax: true, precio: true, canal: true,
          producto: { select: { codigo: true, aplicaDomicilio: true, sobreCostoDomicilio: true } },
        },
      })
      for (const f of filas) {
        const entrada = tramosPorProducto.get(f.producto.codigo) ?? {
          tramos: [],
          sobreCosto: dto.canal === 'DOMICILIO' && f.producto.aplicaDomicilio ? Number(f.producto.sobreCostoDomicilio) : 0,
        }
        entrada.tramos.push({ cantMin: f.cantMin, cantMax: f.cantMax, precio: Number(f.precio), canal: f.canal as TramoConfig['canal'] })
        tramosPorProducto.set(f.producto.codigo, entrada)
      }
    }
    const itemsConAutorizacion = dto.items.map((i) => {
      const cfg = i.precioOrigen === 'volumen' ? tramosPorProducto.get(i.producto) : undefined
      return {
        ...i,
        autorizadoPorAdmin: autorizadoPorProducto.get(i.producto) ?? false,
        tramoVolumen: cfg ? resolverTramoVolumen(cfg.tramos, i.cantPedido, Number(i.precio), cfg.sobreCosto, dto.canal === 'DOMICILIO' ? 'DOMICILIO' : dto.canal === 'PUNTO' ? 'PUNTO' : undefined) : null,
      }
    })
    // Dirección de texto efectiva (regla única pickDireccionTexto): el
    // snapshot propio del pedido gana sobre negocio, que gana sobre cliente.
    const direccionEfectiva = pickDireccionTexto({
      cliente,
      negocio,
      overrideDireccion: dto.direccionEntrega,
      overrideBarrio: dto.barrioEntrega,
    })
    const destinoGuardado = pickDireccionTexto({ cliente, negocio })
    const normalizar = (value: string | null | undefined) => (value ?? '').trim().toLowerCase()
    const ubicacionEntregaUrl = mapsLinkParaCompartirPedido({
      pedido: { lat: dto.entregaLat, lng: dto.entregaLng },
      cliente,
      negocio,
      destinoDistintoSinPin:
        normalizar(direccionEfectiva.direccion) !== normalizar(destinoGuardado.direccion)
        || normalizar(direccionEfectiva.barrio) !== normalizar(destinoGuardado.barrio),
    })
    return apiSuccess({
      pedido: {
        ...dto,
        ubicacionEntregaUrl,
        exigible,
        items: itemsConAutorizacion,
        nombreCli: dto.clienteId === 'CONSUMIDOR_FINAL' ? 'Consumidor Final' : (cliente?.nombre || 'Desconocido'),
        apellidoCli: cliente?.apellido || null,
        telefonoCli: cliente?.telefono || '',
        zonaCli: direccionEfectiva.direccion,
        barrioCli: direccionEfectiva.barrio,
        nombreNegocioCli: nombreNegocio,
        horaAperturaCli: horaApertura,
        rutaNombre,
        // Fase 4b — capa 2 del peek
        pendienteN2,
        embarqueResumen,
        pedidosVinculados,
        casosAbiertos: casosAbiertos.map((c) => ({
          id: c.id,
          alertaTipo: c.alertaTipo,
          severidad: c.severidad,
          status: c.status,
        })),
        entregaResumen,
        recurrencia,
        // P1-1 PR B (#379)
        pagosDetalle: pagosAplicados.estado === 'NO_APLICA' ? pagosDetalle : [],
        pagosAplicados,
        ...(pagosAplicados.estado === 'NO_APLICA' ? {} : {
          pagos: pagosAplicados.estado === 'CONCILIADO' ? pagosAplicados.efectivo.filas.map(({ metodo, monto }) => ({ metodo, monto })) : [],
          factura: dto.factura ? { ...dto.factura, abonos: [] } : null,
        }),
        creadoPor: selfRow?.createdBy?.nombre ?? null,
      },
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching pedido detail:')
    return apiError('Error', 500)
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  // FIX (hallazgo antifraude 2026-09-06, revisión ALS/Plan Técnico UX de
  // Pedidos): esta ruta editaba items/precio/estado sin `requireRole` — el
  // comentario de `requireOwnership` (auth-check.ts) documentaba desde
  // antes que "write operations are still blocked at the route handler
  // level via requireRole([ADMIN, ASISTENTE])", pero esa llamada nunca
  // existió acá. Sin este check, cualquier rol que superara
  // `requireOwnership` (p.ej. un REPARTIDOR dueño del embarque del
  // pedido) podía editar cantidades/precio vía este endpoint genérico —
  // el mismo vector ya corregido una vez para resolver-disputa (commit
  // 3.1 plan antifraude).
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  const hasAccess = await requireOwnership('pedido', id, getUserFromSession(authResult))
  if (!hasAccess) return apiError('Forbidden', 403)
  try {
    const body = await request.json()
    // commit 0e: casoId opcional en el body para vincular este UPDATE
    // con un Caso (alerta antifraude). Se extrae ANTES de validar
    // con Zod porque el schema no incluye casoId (es metadata forense,
    // no dato de negocio).
    const casoId: string | null = typeof body?.casoId === 'string' ? body.casoId : null

    // Contrato de campos: ningún cambio pedido puede descartarse en silencio.
    const { solicitados, rechazados } = clasificarCamposPut(body)
    if (Object.keys(rechazados).length > 0) {
      return apiError(
        `Campos no soportados en la edición: ${Object.keys(rechazados).join(', ')}. No se aplicó ningún cambio.`,
        422,
        { code: 'CAMPO_NO_SOPORTADO', fieldErrors: rechazados },
      )
    }
    if (solicitados.length === 0) {
      return apiError('La petición no pide ningún cambio.', 422, { code: 'SIN_CAMBIOS_SOLICITADOS' })
    }

    const parsed = PedidoUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }
    if (parsed.data.items !== undefined && parsed.data.items.length === 0) {
      return apiError('Un pedido necesita al menos un producto.', 422, { code: 'ITEMS_VACIOS' })
    }
    // `estado` (legacy) y `estadoEntrega` son el mismo cambio: si vienen ambos, deben coincidir.
    if (parsed.data.estado && parsed.data.estadoEntrega && parsed.data.estado !== parsed.data.estadoEntrega) {
      return apiError('`estado` y `estadoEntrega` no coinciden.', 422, { code: 'CONFLICTO_ESTADO' })
    }

    // #1057: poner o cambiar un precio a mano exige el permiso; reenviar el que el pedido ya tiene no.
    let productosAutorizar: string[] = []
    let puedeAutorizarPrecioBajoMinimo = false
    if (hayPrecioManual(parsed.data.items)) {
      const { prisma } = await import('@/lib/prisma')
      const actuales = await prisma.pedidoItem.findMany({ where: { pedidoId: id }, select: { producto: true, precio: true, precioOrigen: true } })
      const hayCambio = hayCambioDePrecioManual(
        parsed.data.items,
        actuales.map((a) => ({ producto: a.producto, precio: Number(a.precio), precioOrigen: a.precioOrigen })),
      )
      const actor = getUserFromSession(authResult)
      const permisoPrecio = (hayCambio || actor.role === ROLES.ADMIN) ? await leerPermisoPrecios(actor.id) : null
      puedeAutorizarPrecioBajoMinimo = permisoPrecio?.excepcionMinimo === true
      if (hayCambio && !permisoPrecio?.manual) return respuestaSinPermisoPrecio()
      // quien tiene el permiso fija el precio: esa línea queda marcada como autorizada
      if (hayCambio) productosAutorizar = (parsed.data.items ?? []).filter((i) => typeof i.precioManual === 'number' && i.precioManual > 0).map((i) => i.producto)
    }

    const result = await actualizarPedidoUseCase.execute({
      pedidoId: id,
      items: parsed.data.items?.map(i => ({
        producto: i.producto as import('@/shared/domain').ProductCode,
        cantidad: i.cantidad,
        precioManual: i.precioManual,
        cantidadRegalo: i.cantidadRegalo,
        motivoRegalo: i.motivoRegalo,
      })),
      estadoEntrega: parsed.data.estadoEntrega ?? parsed.data.estado,
      // `null` y '' LIMPIAN la observación (antes `|| undefined` lo hacía imposible).
      obs: parsed.data.obs === null ? '' : parsed.data.obs,
      actualizarCliente: parsed.data.actualizarCliente ? {
        direccion: parsed.data.actualizarCliente.direccion || undefined,
        barrio: parsed.data.actualizarCliente.barrio || undefined,
      } : undefined,
      direccionEntrega: parsed.data.direccionEntrega,
      barrioEntrega: parsed.data.barrioEntrega,
      entregaLat: parsed.data.entregaLat,
      entregaLng: parsed.data.entregaLng,
      recogerBotellon: parsed.data.recogerBotellon,
      usuarioId: getUserFromSession(authResult).id,
      usuarioRol: getUserFromSession(authResult).role,
      puedeAutorizarPrecioBajoMinimo,
      // La auditoría (incluido casoId) la hace el use case DENTRO de la
      // transacción del lock — una sola fila, todas las ramas, rollback
      // atómico. Ya no se audita post-commit acá (F3, review PR #147).
      casoId: casoId ?? undefined,
    })

    if (productosAutorizar.length > 0) await marcarPreciosManualesAutorizados(id, getUserFromSession(authResult).id, productosAutorizar)

    if (!result.aplicado.sinCambios) publishRealtimeEvent('pedido.updated', id).catch(() => {})

    return apiSuccess({ pedido: result.pedido, aplicado: result.aplicado })
  } catch (error) {
    if (esConciliacion865Protegida(error)) return apiError(MENSAJE_CONCILIACION_865_PROTEGIDA, 409, { code: CONCILIACION_865_PROTEGIDA })
    if (esPedidoTrasladado(error)) return apiError(MENSAJE_PEDIDO_TRASLADADO, 409, { code: 'PEDIDO_TRASLADADO' })
    const regaloError = mapRegaloPedidoError(error)
    if (regaloError) return apiError(regaloError.message, regaloError.status, { code: regaloError.code })
    if (error instanceof Error && error.message === 'PEDIDO_NOT_FOUND') {
      return apiError('Pedido no encontrado', 404)
    }
    if (error instanceof Error && error.message === 'PEDIDO_CERRADO_USE_AJUSTAR_CANTIDAD') {
      return apiError('El pedido ya está cerrado (entregado/cancelado/anulado) — use el flujo de corrección de cantidad', 409, { code: 'PEDIDO_CERRADO_USE_AJUSTAR_CANTIDAD' })
    }
    if (error instanceof Error && error.message === 'CANTIDAD_YA_ENTREGADA_USE_AJUSTAR_CANTIDAD') {
      return apiError('Ya se entregó cantidad de este pedido — use el flujo de corrección de cantidad', 409, { code: 'CANTIDAD_YA_ENTREGADA_USE_AJUSTAR_CANTIDAD' })
    }
    if (error instanceof CompromisoFisicoError) return apiError(error.message, 409, { code: error.code })
    if (error instanceof PrecioBajoMinimoError) {
      return apiError('Hay precios por debajo del mínimo de venta. Corrige el precio para guardar el cambio.', 422, { code: 'PRECIO_BAJO_MINIMO', violaciones: error.violaciones })
    }
    const sinPrecio = await mapPrecioNoResueltoError(error, 'pedido')
    if (sinPrecio) return apiError(sinPrecio.message, sinPrecio.status, { code: sinPrecio.code, productos: sinPrecio.productos })
    if (error instanceof Error && error.name === 'UbicacionEntregaInvalidaError') {
      return apiError('La ubicación del domicilio debe traer latitud y longitud válidas.', 422, { code: 'UBICACION_ENTREGA_INVALIDA' })
    }
    const recogida = respuestaRecogidaBotellon(error)
    if (recogida) return recogida
    if (error instanceof Error && error.name === 'UbicacionSoloDomicilioError') {
      return apiError('La ubicación de destino solo aplica a pedidos a domicilio.', 422, { code: 'UBICACION_SOLO_DOMICILIO' })
    }
    if (error instanceof Error && error.name === 'EntregaInsuficienteError') {
      return apiError('Necesitamos información para localizar el domicilio: una dirección escrita o una ubicación.', 422, { code: 'ENTREGA_INSUFICIENTE' })
    }
    if (error instanceof PedidoCerradoError) {
      return apiError(
        `El pedido ya está ${error.estado.toLowerCase()}: ${error.campos.join(', ')} es historia y no se edita.`,
        409,
        { code: 'PEDIDO_CERRADO' },
      )
    }
    if (error instanceof TotalMenorAPagadoError) {
      const { totalNuevo, totalPagado, diferencia, totalAnterior } = error.impacto
      return apiError(
        `El nuevo total ($${totalNuevo}) queda por debajo de lo ya cobrado ($${totalPagado}): la diferencia de $${diferencia} requiere una decisión (devolución, saldo a favor o ajuste) que esta edición no toma. No se guardó ningún cambio.`,
        409,
        { code: 'TOTAL_MENOR_A_PAGADO', impacto: { totalAnterior, totalNuevo, totalPagado, diferencia } },
      )
    }
    if (error instanceof OperacionEspecializadaError) {
      return apiError(
        `Este endpoint no ejecuta el cambio a ${error.destino}. ${error.via}`,
        409,
        { code: 'OPERACION_ESPECIALIZADA', fieldErrors: { estado: [error.via] } },
      )
    }
    if (error instanceof EdicionEconomicaN2Error) {
      return apiError(
        'Este pedido tiene gestión N2 o un diferencial ya aplicado: sus cantidades se corrigen con «Corregir cantidad» (ajustar-cantidad), no editando. No se guardó ningún cambio.',
        409,
        { code: 'PEDIDO_CON_N2_USE_AJUSTAR_CANTIDAD' },
      )
    }
    if (error instanceof LineasDuplicadasError) {
      return apiError(
        `El pedido tiene el mismo producto en más de una línea (${error.productos.join(', ')}). Una línea por producto: corrija los datos antes de editar. No se guardó ningún cambio.`,
        409,
        { code: 'LINEAS_DUPLICADAS' },
      )
    }
    if (error instanceof EdicionNoPersistidaError) {
      logger.error({ campos: error.campos, pedidoId: id }, 'Edición de pedido no persistida (revertida)')
      return apiError('La edición no se pudo guardar completa y se revirtió. Intente de nuevo.', 500, { code: 'EDICION_NO_PERSISTIDA' })
    }
    if (error instanceof Error && error.message.startsWith('Transición inválida')) {
      return apiError(error.message, 409, { code: 'TRANSICION_INVALIDA' })
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error updating pedido:')
    return apiError('Error updating', 500)
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    // commit 0e: casoId opcional en el body
    let casoId: string | null = null
    try {
      const body = await request.json()
      casoId = typeof body?.casoId === 'string' ? body.casoId : null
    } catch {
      // body vacio o invalido: OK, casoId queda null
    }

    // Try anular (requires ENTREGADO), fallback to cancelar
    try {
      const result = await anularPedidoUseCase.execute({ pedidoId: id, actorId: getUserFromSession(authResult).id, actorRol: (authResult as { user?: { role?: string } }).user?.role })
      logAudit({
        entidad: 'Pedido',
        registroId: id,
        accion: 'DELETE',
        datos: { estado: 'ANULADO' },
        usuarioId: getUserFromSession(authResult).id,
        casoId,
      })
      publishRealtimeEvent('pedido.updated', id).catch(() => {})
      return apiSuccess({ pedido: result.pedido })
    } catch (err) {
      // If anular fails because pedido is not ENTREGADO, try cancelar
      // But if it fails because pedido doesn't exist, return 404
      if (err instanceof Error && err.message === 'PEDIDO_NOT_FOUND') {
        return apiError('Pedido no encontrado', 404)
      }
      // #1029 HU-05: un pedido con comisión afectada o de día cerrado se anula desde Pedidos, con revisión.
      if (err instanceof AnulacionProtegidaError) {
        return apiError(err.code === 'IMPACTO_SIN_REVISAR' ? 'Este pedido necesita revisar qué afecta la anulación. Anúlalo desde Pedidos.' : err.message, err.code === 'REQUIERE_ADMIN' ? 403 : 409, { code: err.code })
      }
      const result = await cancelarPedidoUseCase.execute({ pedidoId: id, actorId: getUserFromSession(authResult).id })
      logAudit({
        entidad: 'Pedido',
        registroId: id,
        accion: 'DELETE',
        datos: { estado: 'CANCELADO' },
        usuarioId: getUserFromSession(authResult).id,
        casoId,
      })
      publishRealtimeEvent('pedido.updated', id).catch(() => {})
      return apiSuccess({ pedido: result.pedido })
    }
  } catch (error) {
    if (esConciliacion865Protegida(error)) return apiError(MENSAJE_CONCILIACION_865_PROTEGIDA, 409, { code: CONCILIACION_865_PROTEGIDA })
    if (esPedidoTrasladado(error)) return apiError(MENSAJE_PEDIDO_TRASLADADO, 409, { code: 'PEDIDO_TRASLADADO' })
    if (error instanceof Error && error.message === 'PEDIDO_NOT_FOUND') {
      return apiError('Pedido no encontrado', 404)
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error deleting pedido:')
    return apiError('Error deleting', 500)
  }
}
