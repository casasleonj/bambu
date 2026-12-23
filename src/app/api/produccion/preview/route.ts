import { ajustesInventarioEntre } from '@/lib/ajustes-inventario'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES_GESTION_PRODUCCION } from '@/lib/produccion-acceso'
import { getVentasDelDia } from '@/lib/ventas'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { resolverStockInicial } from '@/lib/stock-inicial'
import { startOfDayInBogota, dateRangeForDay, todayInBogota } from '@/lib/date-helpers'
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
    const fechaStr = fechaParam ? fechaParam.split('T')[0] : todayInBogota()
    const startOfDay = startOfDayInBogota(fechaStr)
    // #746 / #630 F1: [inicio del día, inicio del siguiente) en Bogotá. Con el
    // fin inclusivo 23:59:59.999 y `lt` se perdía un embarque del último instante.
    const diaComercial = dateRangeForDay(fechaStr)

    const [stockInicial, ventas, previas, embarquesCerrados, embarquesDelDia, ajustesDia] = await Promise.all([
      // #645: para un día atrasado, el último cierre ANTERIOR a ese día
      resolverStockInicial(prisma, fechaParam ? startOfDay : undefined),
      getVentasDelDia(new Date(`${fechaStr}T12:00:00-05:00`)),
      // #645: lo ya producido ese día (otro sellador u otro turno) forma parte del stock inicial de la siguiente producción
      prisma.produccion.findMany({
        where: { fecha: startOfDay },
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
      ajustesInventarioEntre(prisma, { desde: diaComercial.gte, hasta: diaComercial.lt }),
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

    return apiSuccess({
      stockIniAgua: stockInicial.stockIniAgua + netoPrevioDelDia(previas, 'PACA_AGUA'),
      stockIniHielo: stockInicial.stockIniHielo + netoPrevioDelDia(previas, 'PACA_HIELO'),
      // #618: botellones llenos al empezar (lo llenado por producciones anteriores del día se suma)
      stockIniBotellon: stockInicial.stockIniBotellon + netoPrevioDelDia(previas, 'BOTELLON'),
      ventasBotellon: ventas.botellonVendido,
      ventasAgua: ventas.aguaVendida,
      // #1029 HU-03-B: ajustes de revisión que entraron este día; suman al esperado, no al inicial.
      ajustesAgua: ajustesDia.PACA_AGUA,
      ajustesHielo: ajustesDia.PACA_HIELO,
      ajustesBotellon: ajustesDia.BOTELLON,
      ventasHielo: ventas.hieloVendido,
      repartidores,
      embarquesAbiertos: embarquesDelDia.length > 0,
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching produccion preview:')
    return apiError('Error', 500)
  }
}
