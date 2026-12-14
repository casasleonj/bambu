/**
 * GetDashboardData Use Case.
 *
 * Orchestrates repositories and domain services to produce the full dashboard data.
 * This is the single entry point for the dashboard presentation layer.
 */

import type { FinanzasRepository, FinanzasDashboard } from '../infrastructure/finanzas.repository'
import type { DashboardData, DashboardKPIs } from '../domain'
import {
  pedidosValidos,
  calcularVentas,
  calcularFiados,
  calcularTrend,
  buildVentasPorPrecio,
  calcularVendidos,
  calcularStock,
  calcularFranjasHorarias,
  determinarStockInicial,
} from '../domain'
import type {
  PedidoRepository,
  ProduccionRepository,
  ConfigRepository,
  AlertasRepository,
  GastosRepository,
  EmbarquesRepository,
} from '../infrastructure'
import type { InventarioTablero } from '@/lib/inventario-tablero'
import { dayInBogota } from '@/lib/date-helpers'
import { logger } from '@/lib/logger'

export interface GetDashboardDeps {
  pedidos: PedidoRepository
  produccion: ProduccionRepository
  config: ConfigRepository
  alertas: AlertasRepository
  gastos: GastosRepository
  embarques: EmbarquesRepository
  finanzas?: FinanzasRepository
  /** #650 (2b): unidades entregadas en el día. Sin esto se usa el acumulado por fecha de creación. */
  unidadesDelDia?: (rango: { start: Date; end: Date }) => Promise<{ agua: number; hielo: number; botellon: number }>
  /**
   * #756: inventario de la tarjeta con la misma regla que Producción y Cierre. Recibe el día del corte (YYYY-MM-DD):
   * el último día del periodo, sin pasar de hoy. Sin esto se usa el cálculo anterior (solo pruebas que no lo inyectan).
   */
  inventario?: (dia: string) => Promise<InventarioTablero>
  /** Reloj inyectable para el corte del inventario. */
  ahora?: () => Date
}

/** #756: día del corte del inventario: el último día del periodo, sin pasar de hoy. */
export function diaCorteInventario(rango: { start: Date; end: Date }, ahora: Date): string {
  return dayInBogota(new Date(Math.min(+rango.end - 1, +ahora)))
}

export async function getDashboardData(
  todayRange: { start: Date; end: Date },
  yesterdayRange: { start: Date; end: Date },
  deps: GetDashboardDeps,
): Promise<DashboardData> {
  // La composición productiva siempre provee finanzas. El fallback conserva
  // el contrato de los repositorios inyectados anteriores, sin inventar cobros.
  const financiero: Promise<FinanzasDashboard> =
    deps.finanzas?.leer(todayRange, yesterdayRange) ??
    (async () => {
      const [
        pedidosHoy,
        pedidosAyer,
        baseDia,
        totalGastos,
        fiadosTotal,
        clientesConFiado,
      ] = await Promise.all([
        deps.pedidos.findByDateRange(todayRange.start, todayRange.end),
        deps.pedidos.findByDateRange(yesterdayRange.start, yesterdayRange.end),
        deps.config.getBaseDia(
          todayRange.start.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }),
        ),
        deps.gastos.sumByDateRange(todayRange.start, todayRange.end),
        deps.pedidos.sumFiadosEntregados(),
        deps.alertas.countClientesConFiado(),
      ])
      return {
        pedidosHoy,
        pedidosAyer,
        baseDia,
        totalGastos,
        fiadosTotal,
        clientesConFiado,
        cobros: null,
        consultadoAt: null,
      }
    })()
  const [
    finanzas,
    lastCierre,
    embarquesAbiertos,
    stockAlertas,
    produccionHoy,
    produccionAyer,
    stockConfigs,
    alertasRiesgo,
    casosActivos,
    inventario,
  ] = await Promise.all([
    financiero,
    deps.config.getLastCierre(),
    deps.embarques.countAbiertos(),
    deps.alertas.getStockAlertas(),
    deps.produccion.aggregateByDateRange(todayRange.start, todayRange.end),
    deps.produccion.aggregateByDateRange(
      yesterdayRange.start,
      yesterdayRange.end,
    ),
    deps.config.getStockConfigs(),
    deps.alertas.getRiskAlerts(),
    deps.alertas.getActiveCases(),
    leerInventario(todayRange, deps),
  ])
  const {
    pedidosHoy,
    pedidosAyer,
    baseDia,
    totalGastos,
    fiadosTotal,
    clientesConFiado,
  } = finanzas

  // ── Domain calculations ───────────────────────────────────────────────
  const validosHoy = pedidosValidos(pedidosHoy)
  const validosAyer = pedidosValidos(pedidosAyer)

  const ventasHoy = finanzas.ventasEntregadasHoy?.total ?? calcularVentas(validosHoy)
  const ventasAyer = finanzas.ventasEntregadasAyer?.total ?? calcularVentas(validosAyer)
  const fiadosHoy = calcularFiados(pedidosHoy)

  const vendidos = finanzas.ventasEntregadasHoy?.unidades ?? (deps.unidadesDelDia
    ? await deps.unidadesDelDia(todayRange)
    : calcularVendidos(pedidosHoy))

  const { franjas, maxFranja } = calcularFranjasHorarias(validosHoy)
  const ventasPorPrecio = finanzas.ventasEntregadasHoy?.desglose ?? buildVentasPorPrecio(validosHoy)

  const tieneCierrePrevio = lastCierre !== null
  const stockInicial = determinarStockInicial(
    lastCierre?.stockFinAgua ?? null,
    lastCierre?.stockFinHielo ?? null,
    tieneCierrePrevio,
    stockConfigs,
  )

  // #756: con inventario se muestra su cifra, sin recorte a cero. El cálculo anterior queda solo para quien no lo inyecta.
  const stock = inventario
    ? { agua: inventario.agua, hielo: inventario.hielo }
    : calcularStock({
        stockIniAgua: stockInicial.stockIniAgua,
        stockIniHielo: stockInicial.stockIniHielo,
        produccion: produccionHoy,
        aguaVendida: vendidos.agua,
        hieloVendido: vendidos.hielo,
      })

  // ── KPIs ──────────────────────────────────────────────────────────────
  const kpis: DashboardKPIs = {
    pedidosHoy: validosHoy.length,
    ventasHoy,
    fiadosHoy,
    fiadosTotal,
    clientesConFiado,
    pedidosPendientes: validosHoy.filter((p) => p.estadoEntrega === 'PENDIENTE')
      .length,
    pedidosEntregados: validosHoy.filter((p) => p.estadoEntrega === 'ENTREGADO')
      .length,
    baseDia,
    totalGastos,
    ventasAyer,
    ventasTrend: calcularTrend(ventasHoy, ventasAyer),
    pedidosTrend: calcularTrend(validosHoy.length, validosAyer.length),
    embarquesAbiertos,
    prodPiezasHoy: produccionHoy.piezasProducidas,
    prodPiezasAyer: produccionAyer.piezasProducidas,
    prodPiezasTrend: calcularTrend(
      produccionHoy.piezasProducidas,
      produccionAyer.piezasProducidas,
    ),
    prodEficienciaHoy: produccionHoy.eficiencia,
    prodEficienciaAyer: produccionAyer.eficiencia,
    prodEficienciaTrend: calcularTrend(
      produccionHoy.eficiencia,
      produccionAyer.eficiencia,
    ),
  }

  // ── Assemble result ───────────────────────────────────────────────────
  const fechaHoy = todayRange.start.toLocaleDateString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  return {
    kpis,
    cobros: finanzas.cobros,
    consultadoAt: finanzas.consultadoAt,
    stock,
    ...(inventario !== undefined ? { inventario } : {}),
    produccion: produccionHoy,
    vendidos,
    ventasPorPrecio,
    ventasAdvertencia: {
      sinPrecio: finanzas.ventasEntregadasHoy?.sinPrecio ?? 0,
      aproximados: finanzas.ventasEntregadasHoy?.unidades.aproximados.length ?? 0,
      ayerSinPrecio: finanzas.ventasEntregadasAyer?.sinPrecio ?? 0,
      ayerAproximados: finanzas.ventasEntregadasAyer?.unidades.aproximados.length ?? 0,
    },
    franjasHorarias: franjas,
    maxFranja,
    stockAlertas,
    alertasRiesgo,
    casosActivos,
    fechaHoy,
  }
}

/**
 * #756: undefined sin dependencia inyectada; null si la lectura falla. Una falla no tumba el tablero: la tarjeta muestra
 * el error y no una cifra que se pueda confundir con cero.
 */
async function leerInventario(
  rango: { start: Date; end: Date },
  deps: GetDashboardDeps,
): Promise<InventarioTablero | null | undefined> {
  if (!deps.inventario) return undefined
  const dia = diaCorteInventario(rango, deps.ahora?.() ?? new Date())
  try {
    return await deps.inventario(dia)
  } catch (err) {
    logger.error({ err, dia }, 'dashboard: no se pudo calcular el inventario (#756)')
    return null
  }
}
