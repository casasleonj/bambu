import { esperadoEnBodega, huellaBodega, leerCustodiaBodega, leerFotoBodega } from '@/lib/produccion-bodega'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES_GESTION_PRODUCCION } from '@/lib/produccion-acceso'
import { getVentasDelDia } from '@/lib/ventas'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { resolverStockInicial } from '@/lib/stock-inicial'
import { startOfDayInBogota, dateRangeForDay, todayInBogota, dayInBogota } from '@/lib/date-helpers'
import { netoPrevioDelDia } from '@/lib/produccion-previas'

export async function GET(request: NextRequest) {
  // FIX HIGH (C-SEC-11): Only users with view:produccion can see production preview
  // Previously: requireAuth() only — REPARTIDOR/SELLADOR could see other repartidores' commissions
  // and stock estimates. The permission is needed for the production workflow.
  // #1306: el sellador ve Producción solo para leer su historial; el stock y las ventas del día son de la gestión.
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(ROLES_GESTION_PRODUCCION, authResult)
  if (roleCheck instanceof Response) return roleCheck
  try {
    // FIX 1.6: usar TZ Bogotá explícita para que el rango del día
    // coincida con el guardado en Produccion.fecha
    const fechaParam = request.nextUrl.searchParams.get('fecha')
    const registroId = request.nextUrl.searchParams.get('registroId')
    let registro: { id: string; fecha: Date; createdAt: Date } | null = null
    if (registroId) {
      const admin = await requireRole(['ADMIN'], authResult)
      if (admin instanceof Response) return admin
      registro = await prisma.produccion.findUnique({ where: { id: registroId }, select: { id: true, fecha: true, createdAt: true } })
      if (!registro) return apiError('Producción no encontrada', 404)
    }
    const fechaStr = registro ? dayInBogota(registro.fecha) : fechaParam ? fechaParam.split('T')[0] : todayInBogota()
    const startOfDay = startOfDayInBogota(fechaStr)
    // #746 / #630 F1: [inicio del día, inicio del siguiente) en Bogotá. Con el
    // fin inclusivo 23:59:59.999 y `lt` se perdía un embarque del último instante.
    const diaComercial = dateRangeForDay(fechaStr)

    const [stockInicial, ventas, previas, embarquesCerrados, embarquesDelDia, foto] = await Promise.all([
      // #645: para un día atrasado, el último cierre ANTERIOR a ese día
      resolverStockInicial(prisma, (registro || fechaParam) ? startOfDay : undefined),
      getVentasDelDia(new Date(`${fechaStr}T12:00:00-05:00`)),
      // #645: lo ya producido ese día (otro sellador u otro turno) forma parte del stock inicial de la siguiente producción
      prisma.produccion.findMany({
        where: { fecha: startOfDay, ...(registro ? { id: { not: registro.id }, OR: [
          { createdAt: { lt: registro.createdAt } }, { createdAt: registro.createdAt, id: { lt: registro.id } },
        ] } : {}) },
        select: { items: { select: { producto: true, producido: true, rotas: true, filtradas: true, consumoInterno: true } } },
      }),
      prisma.embarque.findMany({
        where: {
          fecha: diaComercial,
          estado: 'CERRADO',
        },
        include: {
          trabajador: {
            select: {
              id: true,
              nombre: true,
              comRepartAgua: true,
              comRepartHielo: true,
            },
          },
        },
      }),
      prisma.embarque.findMany({
        where: {
          fecha: diaComercial,
          estado: 'ABIERTO',
        },
        select: { id: true },
      }),
      leerFotoBodega(prisma, startOfDay),
    ])

    // Agrupar entregas por repartidor (pacas asignadas - devueltas - rotas)
    const repMap = new Map<string, {
      id: string
      nombre: string
      comRepartAgua: number
      comRepartHielo: number
      entregasAgua: number
      entregasHielo: number
    }>()
    for (const e of embarquesCerrados) {
      const entregasAgua = Math.max(0, e.pacasAgua - e.devueltasAgua - e.rotasAgua)
      const entregasHielo = Math.max(0, e.pacasHielo - e.devueltasHielo - e.rotasHielo)
      const existing = repMap.get(e.trabajador.id)
      if (existing) {
        existing.entregasAgua += entregasAgua
        existing.entregasHielo += entregasHielo
      } else {
        repMap.set(e.trabajador.id, {
          id: e.trabajador.id,
          nombre: e.trabajador.nombre,
          comRepartAgua: Number(e.trabajador.comRepartAgua),
          comRepartHielo: Number(e.trabajador.comRepartHielo),
          entregasAgua,
          entregasHielo,
        })
      }
    }
    const repartidores = Array.from(repMap.values())

    const inicial = { agua: stockInicial.stockIniAgua + netoPrevioDelDia(previas, 'PACA_AGUA'), hielo: stockInicial.stockIniHielo + netoPrevioDelDia(previas, 'PACA_HIELO'), botellon: stockInicial.stockIniBotellon + netoPrevioDelDia(previas, 'BOTELLON') }
    const conInicial = (p: Parameters<typeof foto.porProducto>[0]) => ({ ...foto.porProducto(p), ...(stockInicial.incertidumbreFisica?.includes(p) ? { incierta: true as const,cargaIncierta:true as const } : {}), ...(stockInicial.incertidumbreProduccion?.[p]?{incierta:true as const,produccionInciertaDesde:stockInicial.incertidumbreProduccion[p]}:{}) })
    const agua = conInicial('PACA_AGUA'), hielo = conInicial('PACA_HIELO'), botellon = conInicial('BOTELLON')
    const custodia = fechaStr === todayInBogota() ? await leerCustodiaBodega(prisma) : undefined
    return apiSuccess({
      bodega: {
        esperadoPrevio: { agua: esperadoEnBodega(inicial.agua, 0, agua), hielo: esperadoEnBodega(inicial.hielo, 0, hielo), botellon: esperadoEnBodega(inicial.botellon, 0, botellon) },
        huella: { agua: huellaBodega(inicial.agua, agua), hielo: huellaBodega(inicial.hielo, hielo), botellon: huellaBodega(inicial.botellon, botellon) },
        movimientos: { agua, hielo, botellon },
        ...(custodia ? { custodia } : {}),
      },
      stockIniAgua: stockInicial.stockIniAgua + netoPrevioDelDia(previas, 'PACA_AGUA'),
      stockIniHielo: stockInicial.stockIniHielo + netoPrevioDelDia(previas, 'PACA_HIELO'),
      // #618: botellones llenos al empezar (lo llenado por producciones anteriores del día se suma)
      stockIniBotellon: stockInicial.stockIniBotellon + netoPrevioDelDia(previas, 'BOTELLON'),
      ventasBotellon: ventas.botellonVendido,
      ventasAgua: ventas.aguaVendida,
      // #1029 HU-03-B: ajustes de revisión que entraron este día; suman al esperado, no al inicial.
      ajustesAgua: agua.ajustes,
      ajustesHielo: hielo.ajustes,
      ajustesBotellon: botellon.ajustes,
      ventasHielo: ventas.hieloVendido,
      repartidores,
      embarquesAbiertos: embarquesDelDia.length > 0,
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching produccion preview:')
    return apiError('Error', 500)
  }
}
