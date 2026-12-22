// @tests #756 — el tablero pide el inventario del día del rango y aísla su fallo.
import { describe, it, expect, vi } from 'vitest'
import { getDashboardData, diaCorteInventario } from '@/modules/dashboard/application/get-dashboard-data'
import type { GetDashboardDeps } from '@/modules/dashboard/application/get-dashboard-data'
import type { InventarioTablero } from '@/lib/inventario-tablero'

const finanzas = {
  leer: vi.fn().mockResolvedValue({
    pedidosHoy: [], pedidosAyer: [], baseDia: 0, totalGastos: 0, fiadosTotal: 0,
    clientesConFiado: 0, cobros: null, consultadoAt: null,
  }),
}
function deps(extra: Partial<GetDashboardDeps>): GetDashboardDeps {
  const base = {
    finanzas,
    pedidos: { findByDateRange: vi.fn().mockResolvedValue([]), sumFiadosEntregados: vi.fn().mockResolvedValue(0) },
    produccion: { aggregateByDateRange: vi.fn().mockResolvedValue({ aguaProducida: 5, hieloProducido: 0, perdidasAgua: 0, perdidasHielo: 0 }) },
    config: {
      getBaseDia: vi.fn().mockResolvedValue(0),
      getLastCierre: vi.fn().mockResolvedValue({ stockFinAgua: 90, stockFinHielo: 10 }),
      getStockConfigs: vi.fn().mockResolvedValue({}),
    },
    alertas: {
      getStockAlertas: vi.fn().mockResolvedValue([]),
      getRiskAlerts: vi.fn().mockResolvedValue({
        disputasAbiertas: 0, clientesBloqueados: 0, clientesConflictivos: 0, promesasProximasVencer: 0,
        clientesNoVerificados: 0, pedidosAtrasadosSinAsignar: 0, pedidosHoyEnRiesgo: 0,
      }),
      getActiveCases: vi.fn().mockResolvedValue({ total: 0, criticos: 0, sinResolver48h: 0 }),
      countClientesConFiado: vi.fn().mockResolvedValue(0),
    },
    gastos: { sumByDateRange: vi.fn().mockResolvedValue(0) },
    embarques: { countAbiertos: vi.fn().mockResolvedValue(0) },
  }
  return { ...(base as unknown as GetDashboardDeps), ...extra }
}
const HOY = { start: new Date('2026-12-13T05:00:00Z'), end: new Date('2026-12-14T05:00:00Z') }
const AYER = { start: new Date('2026-12-12T05:00:00Z'), end: HOY.start }
const inv: InventarioTablero = {
  dia: '2026-12-13', agua: 102, hielo: 41, botellon: 7, modo: 'ESTIMADO',
  fuente: { PACA_AGUA: 'TEORICO', PACA_HIELO: 'TEORICO', BOTELLON: 'TEORICO' },
  ultimoCierreDia: '2026-12-10', diasSinCierre: ['2026-12-11', '2026-12-12'], conteoDiaDe: null,
  entregasAproximadas: 0, cierreRegistradoEn: null,
}

describe('#756 diaCorteInventario', () => {
  it('hoy: el día de «ahora» en Bogotá, aunque sea de noche en UTC', () => {
    expect(diaCorteInventario(HOY, new Date('2026-12-14T02:00:00Z'))).toBe('2026-12-13')
  })
  it('rango pasado: el último día del rango, con fin exclusivo o inclusivo', () => {
    const ahora = new Date('2026-12-20T15:00:00Z')
    expect(diaCorteInventario(HOY, ahora)).toBe('2026-12-13')
    expect(diaCorteInventario({ start: HOY.start, end: new Date('2026-12-14T04:59:59.999Z') }, ahora)).toBe('2026-12-13')
  })
  it('rango que termina en el futuro: no pasa de hoy', () => {
    const rango = { start: HOY.start, end: new Date('2026-12-31T05:00:00Z') }
    expect(diaCorteInventario(rango, new Date('2026-12-14T02:00:00Z'))).toBe('2026-12-13')
  })
})

describe('#756 getDashboardData · inventario', () => {
  it('usa el inventario y alinea stock agua/hielo con él', async () => {
    const leer = vi.fn().mockResolvedValue(inv)
    const r = await getDashboardData(HOY, AYER, deps({ inventario: leer, ahora: () => new Date('2026-12-14T02:00:00Z') }))
    expect(leer).toHaveBeenCalledWith('2026-12-13')
    expect(r.inventario).toEqual(inv)
    expect(r.stock).toEqual({ agua: 102, hielo: 41 })
  })
  it('si el inventario falla, el resto del tablero responde y el inventario queda null', async () => {
    const r = await getDashboardData(HOY, AYER, deps({ inventario: vi.fn().mockRejectedValue(new Error('db')) }))
    expect(r.inventario).toBeNull()
    expect(r.kpis.ventasHoy).toBe(0)
  })
  it('sin la dependencia nueva conserva el cálculo anterior y no agrega el campo', async () => {
    const r = await getDashboardData(HOY, AYER, deps({}))
    expect('inventario' in r).toBe(false)
    expect(r.stock.agua).toBe(95)
  })
})
