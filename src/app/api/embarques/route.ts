import { TrabajadorNoAptoRepartoError } from '@/lib/trabajador-reparto'
import { cargarResumenCasosPendientesEmbarques } from '@/lib/embarques-casos-pendientes'
/**
 * Embarques API Route — Thin Controller.
 *
 * Delegates to use cases for business logic.
 * GET and DELETE still use inline logic for backward compatibility.
 * POST delegates to CrearEmbarqueUseCase.
 */

import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole, requirePermission } from '@/lib/auth-check'
import { EmbarqueCreateSchema } from '@/lib/validators'
import { filtroJornadaEmbarque } from '@/lib/embarque-jornada'
import { rangoFechasBogota, todayStringBogota } from '@/lib/dates'
import { logAudit } from '@/lib/audit'
import { calcularPesoDesdeCarga, getCapacidadInfo, type CargaSnapshot } from '@/lib/embarque-capacidad'
import { emptyStock } from '@/lib/stock'
import { ROLES, type Role } from '@/lib/constants'
import type { Prisma } from '@prisma/client'
import { userCan, canVerImportesEmbarque } from '@/lib/permissions'
import { leerConResumenFisico, leerRepartidoresRango } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { publishRealtimeEvent } from '@/lib/realtime'
import { enrichPedidosWithNegocio } from '@/lib/embarque-pedido-enrich'
import { getConfigInt, getConfigBool } from '@/lib/config'
import { leerMiRuta } from '@/lib/mi-ruta-servidor'
import { leerDeudasRuta } from '@/lib/cobro-ruta-deudas'
import { MAX_UNIDADES } from '@/modules/embarques/domain/services/embarque-validation.service'

/**
 * Convierte un input type="time" ("HH:MM") en un Date UTC, asumiendo que la
 * hora es local a Bogotá (UTC-5). Evita `new Date("HH:MM")` (Invalid Date)
 * y el bug de "hoy" en UTC documentado en AGENTS.md (issue #17).
 */
function horaSalidaToDate(horaSalida: string): Date {
  return new Date(`${todayStringBogota()}T${horaSalida}:00-05:00`)
}

// DDD imports
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTrabajadorEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaTrabajadorEmbarqueRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { StockValidator } from '@/modules/embarques/infrastructure/stock/StockValidator'
import { CrearEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CrearEmbarqueUseCase'
import { CancelarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CancelarEmbarqueUseCase'

// Infrastructure dependencies (lazy-instantiated)
const embarqueRepo = new PrismaEmbarqueRepository()
const productoRepo = new PrismaEmbarqueProductoRepository()
const txManager = new PrismaTransactionManager()
const stockRepo = new StockValidator()
const workerRepo = new PrismaTrabajadorEmbarqueRepository()

export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const session = authResult as { user?: { id?: string; role?: string } }
  try {
    // La lectura activa comparte el DTO positivo de la página y jamás acepta
    // un trabajador/embarque elegido por el cliente; null es un estado válido.
    if (request.nextUrl.searchParams.get('miRuta') === 'true') {
      const permitido = await requirePermission('view:repartidor', authResult)
      if (permitido instanceof Response) return permitido
      const userId = session.user?.id
      if (!userId) return apiError('No autorizado', 401)
      const preciosOcultos = session.user?.role === ROLES.REPARTIDOR && await getConfigBool('BLOQUEAR_PRECIOS_REPARTIDOR', false)
      const ruta = await leerMiRuta(userId, preciosOcultos)
      const deudasRuta = ruta?.deudas.length ? await leerDeudasRuta(ruta.deudas) : {}
      const response = apiSuccess({ embarque: ruta?.embarque ?? null, preciosOcultos, deudasRuta })
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    }

    const desde = request.nextUrl.searchParams.get('desde')
    const hasta = request.nextUrl.searchParams.get('hasta')
    const all = request.nextUrl.searchParams.get('all')
    const estado = request.nextUrl.searchParams.get('estado')
    const stock = request.nextUrl.searchParams.get('stock')
    const vistaOperativa = request.nextUrl.searchParams.get('resumenFisico') === 'true' &&
      stock !== 'true' && userCan(session.user?.role as Role | undefined, 'view:embarques')
    // El contrato nuevo es opt-in; los consumidores de stock/cierre/pedidos
    // conservan la respuesta y las reglas de paginación anteriores.
    const paginaRaw = Number(request.nextUrl.searchParams.get('pagina') ?? 1)
    const pagina = Number.isSafeInteger(paginaRaw) && paginaRaw > 0 && paginaRaw <= 10_000 ? paginaRaw : 1

    const where: Record<string, unknown> = {}

    if (session.user?.role === 'REPARTIDOR') {
      // La lista propia no contiene el estado financiero/global de la oficina.
      // Mi Ruta refresca pedidos mediante el DTO de misión activa.
      if (request.nextUrl.searchParams.get('stock') === 'true') return apiError('No tiene permisos', 403)
      if (!session.user.id) return apiError('No autorizado', 401)
      const embarques = await prisma.embarque.findMany({
        where: {
          trabajador: { userId: session.user.id, activo: true },
          ...(estado ? { estado: estado as import('@prisma/client').EstadoEmbarque } : {}),
          ...(all === 'true' ? {} : { fecha: rangoFechasBogota(desde, hasta) ?? rangoFechasBogota(todayStringBogota(), todayStringBogota()) }),
        },
        select: { id: true, numero: true, numeroDia: true, numeroViajeDia: true, jornadaDespacho: true, estado: true, fecha: true,
          ruta: { select: { nombre: true } }, pacasAgua: true, pacasHielo: true },
        orderBy: [{ fecha: 'desc' }, { numero: 'desc' }],
      })
      const response = apiSuccess({ embarques, total: embarques.length })
      response.headers.set('Cache-Control', 'private, no-store')
      return response
    }

    // FIX UX: "Todos" (sin filtro estado) debe incluir CANCELADO. Antes se
    // excluía implícitamente, lo que hacía que un embarque cancelado
    // "desapareciera" de la vista default y solo fuera visible pidiendo
    // ?estado=CANCELADO explícitamente — contra-intuitivo para el usuario.
    if (estado) {
      where.estado = estado
    }

    if (!(all === 'true')) {
      // #746: día Bogotá semiabierto [00:00, 00:00 del día siguiente). Antes, sin fechas, usaba
      // `lt` 23:59:59.999 (fin inclusivo de getTodayRange) y perdía el último milisegundo de hoy.
      const hoy = todayStringBogota()
      const rango = rangoFechasBogota(desde, hasta) ?? rangoFechasBogota(hoy, hoy)!
      if (vistaOperativa) Object.assign(where, filtroJornadaEmbarque(rango))
      else where.fecha = rango
    }

    // Las opciones abarcan el día/rango autorizado completo, no solo esta página ni el padrón vigente.
    const whereRango = { ...where } as Prisma.EmbarqueWhereInput
    const trabajadorId = request.nextUrl.searchParams.get('trabajadorId')
    if (vistaOperativa && trabajadorId) where.AND = [{ trabajadorId }]

    const leerListado = (db: Prisma.TransactionClient) => Promise.all([
      db.embarque.findMany({
        where,
        ...(vistaOperativa ? { skip: (pagina - 1) * 100, take: 100 } : {}),
        include: {
          ruta: { select: { id: true, nombre: true } },
          productos: true,
          // Command Center (Fase 3): conteo de actividad del ledger nuevo para
          // la "fila de actividad" de la tarjeta. Mismo round-trip Prisma, sin
          // N+1. Ver docs/embarques/02-api-contract.md §1.
          _count: {
            select: {
              pedidos: true,
              movimientos: true,
              recoveries: true,
              sustituciones: true,
              responsibilityCases: true,
            },
          },
          trabajador: {
            select: { id: true, nombre: true, capacidadKg: true, comPacaAgua: true, comPacaHielo: true, comBotellon: true, comRepartAgua: true, comRepartHielo: true, comRepartBotellon: true },
          },
          pedidos: {
            take: 50,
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
              items: { select: { producto: true, cantPedido: true, cantEntrega: true, cantRegaloPedido: true, cantRegaloEntrega: true } },
              negocioId: true,
              cliente: { select: { id: true, nombre: true, apellido: true, barrio: true, telefono: true } },
            },
            orderBy: { numero: 'asc' },
          },
        },
        orderBy: vistaOperativa ? [{ fecha: 'desc' }, { numeroDia: 'desc' }, { numero: 'desc' }, { id: 'desc' }] : [{ fecha: 'desc' }, { numero: 'desc' }],
      }),
      db.embarque.count({ where }),
      vistaOperativa ? leerRepartidoresRango(db, whereRango) : Promise.resolve([]),
    ])
    // La vista paginada puede pedir el stock en el mismo viaje; no ejecuta
    // una segunda lectura legacy all=true que devolvería todas las tarjetas.
    const incluirStock = vistaOperativa && request.nextUrl.searchParams.get('incluirStock') === 'true'
      && !desde && !hasta && all !== 'true'
    const [lectura, stockOperativo] = await Promise.all([
      vistaOperativa
        ? leerConResumenFisico(prisma, leerListado, ([filas]) => filas.map(e => e.id), canVerImportesEmbarque(session.user?.role))
        : leerListado(prisma).then(value => ({ value, resumenes: null })),
      incluirStock ? import('@/lib/stock').then(m => m.getStockDisponible()).catch(() => null) : Promise.resolve(null),
    ])
    const [embarquesRaw, total, repartidoresRango] = lectura.value

    // FIX N+1: antes se llamaba enrichPedidosWithNegocio() una vez por
    // embarque (2 queries — negocios + clientes — por cada uno), hasta 2N
    // round trips a la DB para N embarques. Ahora se aplanan todos los
    // pedidos de todos los embarques y se enriquecen en una sola llamada
    // (2 queries totales); el orden se preserva así que se puede volver a
    // repartir por embarque usando la longitud de cada `e.pedidos` original.
    const casosPendientes = await cargarResumenCasosPendientesEmbarques(prisma, embarquesRaw.map(e => e.id), session.user?.role)
    const allPedidos = embarquesRaw.flatMap((e) => e.pedidos)
    const allPedidosEnriquecidos = await enrichPedidosWithNegocio(allPedidos)

    let cursor = 0
    const embarques = embarquesRaw.map((e) => {
      const carga: CargaSnapshot = emptyStock() as CargaSnapshot
      for (const prod of e.productos) {
        const key = prod.producto as keyof typeof carga
        if (key in carga) carga[key] = prod.cargadas
      }
      if (e.productos.length === 0) {
        carga.PACA_AGUA = e.pacasAgua
        carga.PACA_HIELO = e.pacasHielo
      }
      const totalPacas = Object.values(carga).reduce((s, v) => s + v, 0)
      const pesoKg = calcularPesoDesdeCarga(carga)
      const capacidadKg = e.trabajador.capacidadKg || 500
      const capacidadInfo = getCapacidadInfo(totalPacas, pesoKg, capacidadKg)
      const pedidosEnriquecidos = allPedidosEnriquecidos.slice(cursor, cursor + e.pedidos.length)
      cursor += e.pedidos.length
      return {
        ...e,
        casosPendientes: casosPendientes.get(e.id),
        ...(lectura.resumenes ? { resumenFisico: lectura.resumenes.get(e.id) ?? null } : {}),
        pedidos: pedidosEnriquecidos.map((p) => ({
          ...p,
          total: Number(p.total),
          totalPagado: Number(p.totalPagado),
          saldo: Number(p.saldo),
        })),
        totalPacas,
        pesoKg,
        capacidadKg,
        capacidadInfo,
      }
    })

    if (stock === 'true') {
      const { getStockDisponible } = await import('@/lib/stock')
      const stockResult = await getStockDisponible()
      return apiSuccess({ embarques, total, stock: stockResult.stock, tieneStockEstimado: stockResult.tieneEstimado })
    }

    return apiSuccess({ embarques, total, ...(vistaOperativa ? { pagina, tamanoPagina: 100, repartidoresRango } : {}), ...(stockOperativo ? { stock: stockOperativo.stock } : {}) })
  } catch (_error) {
    return apiError('Error cargando embarques')
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck

  const session = authResult as { user?: { id?: string } }

  try {
    const body = await request.json()
    const parsed = EmbarqueCreateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError('Datos invalidos', 400, { formErrors: [formatZodError(parsed.error)] })
    }

    // Delegate to use case
    const useCase = new CrearEmbarqueUseCase(embarqueRepo, workerRepo, stockRepo, productoRepo, txManager)

    const carga: Record<string, number> = {}
    for (const item of parsed.data.carga) {
      carga[item.producto] = item.cargadas
    }

    const maxUnidades = await getConfigInt('MAX_UNIDADES_EMBARQUE', MAX_UNIDADES)

    const result = await useCase.execute({
      trabajadorId: parsed.data.trabajadorId,
      rutaId: parsed.data.rutaId,
      carga: carga as never,
      tipoMoto: parsed.data.tipoMoto,
      baseDinero: parsed.data.baseDinero,
      horaSalida: horaSalidaToDate(parsed.data.horaSalida),
      obs: parsed.data.obs,
      createdById: session.user?.id,
      verificarStock: true,
      maxUnidades,
      offlineId: parsed.data.offlineId,
      versionAlta: parsed.data.versionAlta,
    })

    logAudit({
      entidad: 'Embarque',
      registroId: result.id,
      accion: 'CREATE',
      datos: { numero: result.numero, numeroDia: result.numeroDia, trabajadorId: result.trabajadorId },
      usuarioId: session.user?.id,
    })

    publishRealtimeEvent('embarque.created', result.id).catch(() => {})

    return apiSuccess({ embarque: result }, 201)
  } catch (error) {
    if (error instanceof TrabajadorNoAptoRepartoError) return apiError(error.message, 400, { code: error.code })
    const message = error instanceof Error ? error.message : 'Unknown'
    if (message === 'TRABAJADOR_NOT_FOUND') {
      return apiError('Trabajador no encontrado', 400)
    }
    if (message.includes('no tiene moto')) {
      return apiError('Este trabajador no tiene moto asignada', 400)
    }
    if (message === 'EMBARQUE_CLAVE_ALTA_REQUERIDA')
      return apiError('Actualiza la aplicación para preparar otro embarque sin duplicar la carga.', 409, { code: message })
    if (message === 'EMBARQUE_REFERENCIA_DISTINTA')
      return apiError('La referencia de creación no coincide con el embarque original o su carga.', 409, { code: message })
    if (message.startsWith('STOCK_INSUFFICIENT')) {
      return apiError(message.replace('STOCK_INSUFFICIENT: ', 'Stock insuficiente: '), 400)
    }
    if (message.includes('excede el maximo de')) {
      return apiError(message, 400)
    }
    if (message.includes('peso') || message.includes('capacidad')) {
      return apiError('La carga excede la capacidad de la moto', 400)
    }
    if (message.includes('P2002') || message.includes('unique constraint')) {
      return apiError('Ya existe un embarque con ese numero para este repartidor hoy', 409)
    }
    logger.error({ err: message }, 'Error creating embarque:')
    return apiError(`Error creando embarque: ${message}`, 500)
  }
}

export async function DELETE(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  // Misma acción que DELETE /api/embarques/[id] (cancelar embarque) → mismo rol.
  // Antes exigía solo ADMIN, mientras el endpoint por-id acepta ADMIN+ASISTENTE:
  // una inconsistencia real señalada por la auditoría (B.8 #2 / plan A.3.6).
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return apiError('ID requerido', 400)

    // We need a pedido repo for cancel — inline for now
    const pedidoRepo = {
      async findByEmbarqueId(embarqueId: string, tx?: unknown) {
        const client = (tx as typeof prisma) ?? prisma
        const raw = await client.pedido.findMany({
          where: { embarqueId },
          select: { id: true },
        })
        return raw.map((p: { id: string }) => ({ id: p.id, numero: 0, clienteId: '', clienteNombre: '', embarqueId, estadoEntrega: '', estado: '', total: 0, items: [], pagos: [] }))
      },
      async reassignToEmbarque(pedidoId: string, nuevoEmbarqueId: string | null, tx?: unknown) {
        const client = (tx as typeof prisma) ?? prisma
        await client.pedido.update({
          where: { id: pedidoId },
          data: { embarqueId: nuevoEmbarqueId, estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE' },
        })
      },
    }

    const cancelUseCase = new CancelarEmbarqueUseCase(embarqueRepo, pedidoRepo as never, txManager)
    await cancelUseCase.execute({ id })

    publishRealtimeEvent('embarque.deleted', id).catch(() => {})
    // Pedidos reasignados también cambiaron de estado/embarque.
    const reasignados = await pedidoRepo.findByEmbarqueId(id)
    reasignados.forEach((p) => {
      publishRealtimeEvent('pedido.updated', p.id).catch(() => {})
    })

    return apiSuccess({ message: 'Embarque cancelado' })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown'
    if (message.includes('Solo se pueden cancelar') || message.includes('transicion')) {
      return apiError('Solo se pueden cancelar embarques abiertos', 400)
    }
    if (message === 'EMBARQUE_NOT_FOUND') {
      return apiError('Embarque no encontrado', 404)
    }
    return apiError('Error cancelando embarque')
  }
}
