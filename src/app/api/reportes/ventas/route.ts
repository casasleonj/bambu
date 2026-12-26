import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { leerMetodosAplicadosVentas } from '@/lib/reporte-ventas-pagos'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { getPrismaPagination, buildPaginationResponse } from '@/lib/pagination'
import { z } from 'zod'
import { EstadoEntrega } from '@prisma/client'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import { startOfDayInBogota, dateRangeForDay } from '@/lib/date-helpers'

const ReporteVentasSchema = z.object({
  start: z.string().datetime().optional().or(z.string().date()),
  end: z.string().datetime().optional().or(z.string().date()),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  all: z.coerce.boolean().optional(),
})

function inicioDelRango(value: string | undefined): Date {
  if (!value) {
    const d = new Date()
    d.setDate(d.getDate() - 30)
    return d
  }
  if (value.includes('T')) return new Date(value)
  return startOfDayInBogota(value)
}

/**
 * #746: un `end` de solo fecha cubre ese día Bogotá completo con fin semiabierto (`lt` inicio del día
 * siguiente). Con `lte` 23:59:59.999 se perdía un pedido guardado en el último milisegundo del día.
 * Un `end` con hora explícita (ISO) o ausente (ahora) se respeta tal cual, con `lte`.
 */
function finDelRango(value: string | undefined): { lte: Date } | { lt: Date } {
  if (!value) return { lte: new Date() }
  if (value.includes('T')) return { lte: new Date(value) }
  return { lt: dateRangeForDay(value).lt }
}

export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(['ADMIN', 'CONTADOR'], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const validation = ReporteVentasSchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams.entries())
    )
    if (!validation.success) {
      return apiError('Parámetros inválidos', 400, validation.error.flatten())
    }

    const { start, end, page, pageSize, all } = validation.data

    const dateFilter = {
      gte: inicioDelRango(start),
      ...finDelRango(end),
    }

    const where = {
      fecha: dateFilter,
      estadoEntrega: { notIn: [EstadoEntrega.CANCELADO, EstadoEntrega.ANULADO] },
    }

    const pagination = all ? { all: true } : { page: page ?? 1, pageSize: pageSize ?? 10 }
    const prismaPagination = getPrismaPagination(pagination)

    const [pedidos, total, ventasAgg, pagosPorMetodo, fiadoAgg] = await prisma.$transaction(tx => Promise.all([
      tx.pedido.findMany({
        where,
        include: { cliente: true, pagos: true },
        orderBy: { fecha: 'desc' },
        ...prismaPagination,
      }),
      tx.pedido.count({ where }),
      tx.pedido.aggregate({
        where,
        _sum: {
          total: true,
          totalPagado: true,
          cPacaAguaPed: true,
          cPacaHieloPed: true,
          cBotellonFabPed: true,
          cBotellonDomPed: true,
          cBolsaAguaPed: true,
          cBolsaHieloPed: true,
        },
      }),
      leerMetodosAplicadosVentas(tx, dateFilter),
      tx.pedido.aggregate({
        where: { ...where, saldo: { gt: 0 }, estadoEntrega: EstadoEntrega.ENTREGADO },
        _sum: { saldo: true },
      }),
    ]), { isolationLevel: 'RepeatableRead', timeout: 20000 })

    const resumen = {
      totalPedidos: total,
      totalVentas: Number(ventasAgg._sum.total ?? 0),
      totalPagado: Number(ventasAgg._sum.totalPagado ?? 0),
      totalFiado: Number(fiadoAgg._sum.saldo ?? 0),
      porProducto: {
        pacaAgua: Number(ventasAgg._sum.cPacaAguaPed ?? 0),
        pacaHielo: Number(ventasAgg._sum.cPacaHieloPed ?? 0),
        botellonFab: Number(ventasAgg._sum.cBotellonFabPed ?? 0),
        botellonDom: Number(ventasAgg._sum.cBotellonDomPed ?? 0),
        bolsaAgua: Number(ventasAgg._sum.cBolsaAguaPed ?? 0),
        bolsaHielo: Number(ventasAgg._sum.cBolsaHieloPed ?? 0),
      },
      // Desglose bruto de asignaciones; totalPagado es neto. pedidos.pagos
      // conserva los recibos físicos del registro para consumidores existentes.
      porMetodoPago: pagosPorMetodo,
    }

    return apiSuccess(
      pagination.all
        ? { pedidos, resumen, total }
        : { ...buildPaginationResponse(pedidos, total, pagination.page!, pagination.pageSize!), resumen }
    )
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching reporte ventas:')
    return apiError('Error fetching reporte', 500)
  }
}
