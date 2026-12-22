import { clienteIdDeLectura } from '@/lib/clientes-unificacion'
import { leerExigibles } from '@/lib/entregas-exigibles-db'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { listarPedidosUseCase } from '@/modules/pedidos'
import { buildDateRangeFilter, getTodayRange } from '@/lib/dates'
import { normalizeCanalFilter } from '@/lib/pedido-canal'
import { getAnonymousClientDisplayName } from '@/lib/cliente-canonical'
import { getPaginationParams } from '@/lib/pagination'
import { pickCoords } from '@/lib/geo/pedido-coords'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { cargarEmbarquesLista, camposEmbarqueLista } from '@/lib/embarque-lista'
import type { PedidoResumenDTO } from '@/modules/pedidos/application/dto'
import type { Pedido } from './pedidos-client/types'
import { PedidosClient } from './pedidos-client'
import { pedidosV2Enabled } from '@/lib/flags'
import { consultarPedidos } from '@/lib/pedidos-consulta.repository'
import { leerFiltrosConsulta, type ResultadoConsultaPedidos } from '@/lib/pedidos-consulta'
import { logger } from '@/lib/logger'
import { isRouteAllowed } from '@/lib/permissions'
import type { Role } from '@/lib/constants'

export type { PedidoResumenDTO }

export default async function PedidosPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const sp = await searchParams
  const session = await auth()
  const role = (session?.user as { role?: string } | undefined)?.role

  // Build URLSearchParams from the parsed searchParams for consistent filtering
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(sp)) {
    if (Array.isArray(value)) {
      value.forEach(v => params.append(key, v))
    } else if (value !== undefined) {
      params.set(key, value)
    }
  }

  // Vistas autocontenidas "atrasados"/"enRiesgo" (clic en "Verlos" del banner
  // del dashboard): PedidosClient las resuelve 100% client-side vía su propio
  // usePedidos({atrasados|enRiesgo: true}) — igual que scope=fiados/alertas,
  // este SSR nunca las usa como `initialPedidos` (ver render condicionado a
  // atrasadosParam/enRiesgoParam en pedidos-client/index.tsx). Sin este
  // early-return, cada clic en "Verlos" pagaba una query completa (+
  // enriquecimiento de clientes/negocios) para el listado normal de "hoy"
  // que se descartaba enterito — puro trabajo de servidor desperdiciado en
  // una app pensada para 6 usuarios en 2G/3G rural.
  if (params.get('atrasados') === 'true' || params.get('enRiesgo') === 'true') {
    return <PedidosClient />
  }

  if (pedidosV2Enabled()) {
    if (!isRouteAllowed('/pedidos',role as Role|undefined) || ['fiados','alertas'].includes(params.get('tab')??'')) return <PedidosClient />
    let initialConsulta: ResultadoConsultaPedidos | undefined
    try {
      initialConsulta=await consultarPedidos(leerFiltrosConsulta(params),role??null)
    } catch (error) {
      logger.warn({err:error},'Consulta inicial de Pedidos no disponible; el cliente ofrece reintento')
    }
    return <PedidosClient initialConsulta={initialConsulta} initialActorId={session?.user?.id??undefined}/>
  }

  const pagination = getPaginationParams(params)
  const desde = params.get('desde')
  const hasta = params.get('hasta')
  const all = params.get('all') === 'true'

  // Build filter same as GET /api/pedidos
  const filter: Record<string, unknown> = {}

  // REPARTIDOR role filter
  if (role === 'REPARTIDOR') {
    const userId = session?.user?.id
    if (userId) {
      const trabajador = await prisma.trabajador.findFirst({
        where: { userId },
        select: { id: true },
      })
      if (trabajador) {
        filter.embarqueId = { not: null }
      } else {
        return <PedidosClient />
      }
    }
  }

  // Date filter
  if (all) {
    // No date filter for all=true
  } else {
    const dateFilter = buildDateRangeFilter(desde, hasta)
    if (dateFilter) {
      if (dateFilter.gte) filter.desde = dateFilter.gte
      if (dateFilter.lte) filter.hasta = dateFilter.lte
    } else {
      const { startOfDay, endOfDay } = getTodayRange()
      filter.desde = startOfDay
      filter.hasta = endOfDay
    }
  }

  // Scalar filters
  const clienteFilter = params.get('clienteId')
  if (clienteFilter) filter.clienteId = await clienteIdDeLectura(prisma, clienteFilter)

  const estadoEntregaFilter = params.getAll('estadoEntrega')
  if (estadoEntregaFilter.length > 0) filter.estadoEntrega = estadoEntregaFilter

  const estadoPagoFilter = params.getAll('estadoPago')
  if (estadoPagoFilter.length > 0) filter.estadoPago = estadoPagoFilter

  const origenFilter = params.getAll('origen')
  if (origenFilter.length > 0) filter.origen = origenFilter

  // G6 (ADR-PEDIDO-ORIGEN-CANAL-001): filtro por `canal`; acepta el param
  // legacy `?tipo=ENVIO|PUNTO` normalizándolo (ENVIO→DOMICILIO).
  const canalFilter = normalizeCanalFilter([...params.getAll('canal'), ...params.getAll('tipo')])
  if (canalFilter.length > 0) filter.canal = canalFilter

  const scopeFilter = params.get('scope')
  if (scopeFilter === 'fiados' || scopeFilter === 'alertas') {
    filter.scope = scopeFilter
  }

  // F8-i: faceta "con recurrencia" (solo pedidos habituales).
  if (params.get('conRecurrencia') === 'true') {
    filter.conRecurrencia = true
  }

  let serialized: Pedido[] | null = null
  try {
    const result = await listarPedidosUseCase.execute({
      ...filter,
      page: pagination.page || 1,
      pageSize: pagination.pageSize || 20,
      all,
    })

    // Batch enrichment: load clientes + negocios for legacy display fields
    const clienteIds = [...new Set(result.pedidos.map(p => p.clienteId))]
    const negocioIds = [
      ...new Set(result.pedidos.map(p => p.negocioId).filter((id): id is string => Boolean(id))),
    ]
    const [clientes, negocios, embarquesPorId] = await Promise.all([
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
    ])
    const clienteById = new Map(clientes.map(c => [c.id, c]))
    const negocioById = new Map(negocios.map(n => [n.id, n]))

    const exigibles = await leerExigibles(prisma, { id: { in: result.pedidos.map(p => p.id) } })
    const enriched = result.pedidos.map(p => {
      const cliente = clienteById.get(p.clienteId)
      const negocio = p.negocioId ? negocioById.get(p.negocioId) : undefined
      // Coords efectivas (regla única pickCoords): destino propio del pedido →
      // negocio → cliente.
      const coordsEfectivas = pickCoords({ pedido: { lat: p.entregaLat, lng: p.entregaLng }, cliente, negocio })
      // Dirección de texto efectiva (regla única pickDireccionTexto): el
      // snapshot propio del pedido (direccionEntrega/barrioEntrega) gana
      // sobre negocio, que gana sobre cliente.
      const direccionEfectiva = pickDireccionTexto({
        cliente,
        negocio,
        overrideDireccion: p.direccionEntrega,
        overrideBarrio: p.barrioEntrega,
      })
      return {
        ...p,
        exigible: exigibles.get(p.id) ?? 0,
        nombreCli: getAnonymousClientDisplayName(p.clienteId, 'short') ?? (cliente?.nombre || 'Desconocido'),
        apellidoCli: cliente?.apellido || null,
        telefonoCli: cliente?.telefono || '',
        zonaCli: direccionEfectiva.direccion,
        barrioCli: direccionEfectiva.barrio,
        nombreNegocioCli: negocio?.nombre || null,
        horaAperturaCli: negocio?.horaApertura || null,
        rutaNombre: negocio?.ruta?.nombre || cliente?.ruta?.nombre,
        // ubicación PROPIA del pedido (editable); lat/lng son las efectivas.
        entregaLat: p.entregaLat == null ? null : Number(p.entregaLat),
        entregaLng: p.entregaLng == null ? null : Number(p.entregaLng),
        lat: coordsEfectivas?.lat ?? null,
        lng: coordsEfectivas?.lng ?? null,
        ...camposEmbarqueLista(p.embarqueId, embarquesPorId),
      }
    })

    // Serialize: handle Prisma Decimal/Date types
    serialized = JSON.parse(JSON.stringify(enriched))
  } catch (error) {
    // On error, fall back to client-side fetching (graceful degradation)
    console.error('PedidosPage data fetch failed:', error)
  }

  // JSX fuera del try/catch: los errores de renderizado requieren error boundary,
  // no try/catch. Solo el fetching de datos va dentro del try.
  return (
    <PedidosClient
      initialPedidos={serialized ?? undefined}
    />
  )
}
