// @tests #511/#513: comportamiento del resumen compartido de GET y POST.
// Sustituye comprobaciones regex del código por resultados y contratos de consulta.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { construirResumenCierre } from '@/lib/cierre-resumen'

vi.mock('@/lib/comision-pagada', () => ({ comisionesDelCierre: vi.fn(async () => ({ sellador: 0, pagadoRepartidores: 0, total: 0, repartidores: [], pagosCaja: [] })) }))
vi.mock('@/lib/cobro-cartera', () => ({ resumirAbonosDelDia: vi.fn(async () => ({ total: 0, totalEfectivo: 0, abonosIndependientes: 0, ajustesDeCobros: 0, detalle: { abonos: [], correcciones: [] } })) }))
vi.mock('@/lib/sueldos-pendientes', () => ({ sueldosPendientesAl: vi.fn(async () => []) }))
// #885: «Entregado hoy» sale de la lectura de entregas del día (misma que el Dashboard). Aquí se fija su resultado:
// el pedido sintético salió entero hoy ($500) y `ped-1` (solo lo usa el clasificador de cobros) queda sin valorar,
// así sus pagos no se tratan como adelanto. La lectura real está cubierta en integration/cierre-entregado-hoy-885.
const unidadesCero = { agua: 0, hielo: 0, botellon: 0, bolsaAgua: 0, bolsaHielo: 0, aproximados: [] }
vi.mock('@/lib/unidades-entregadas-dia', async (orig) => ({
  ...(await orig<typeof import('@/lib/unidades-entregadas-dia')>()),
  detalleUnidadesEntregadasDelDia: vi.fn(async () => ({ unidades: unidadesCero, detalle: [] })),
}))
vi.mock('@/modules/dashboard/infrastructure/ventas-entregadas.repository', () => ({
  leerVentasEntregadasDiaPorPedido: vi.fn(async () => ({
    unidades: unidadesCero, desglose: [], total: 500, sinPrecio: 0,
    porPedidoCentavos: new Map([['venta-sintetica', 50_000]]), pedidosSinPrecio: new Set(['ped-1']), conEntregasAnteriores: new Set(),
  })),
}))
const pedido = { fecha: new Date('2026-03-10T17:00:00Z'), numero: 1, clienteId: 'cli-1', negocioId: 'neg-1', cliente: { nombre: 'Titular', apellido: 'Sintético' }, negocio: { nombre: 'Tienda Sintética' } } // #631: la fecha del pedido separa ventas de hoy y fiados anteriores
const registroPago = new Date('2026-03-10T18:00:00Z')
const pagos = [
  { id: 'g1', pedidoId: 'ped-1', metodo: 'EFECTIVO', monto: '123.10', pedido }, { id: 'g2', pedidoId: 'ped-1', metodo: 'TRANSFERENCIA', monto: '234.20', pedido },
  { id: 'g3', pedidoId: 'ped-1', metodo: 'NEQUI', monto: '345.30', pedido }, { id: 'g4', pedidoId: 'ped-1', metodo: 'DAVIPLATA', monto: '456.40', pedido },
  { id: 'g5', pedidoId: 'ped-1', metodo: 'BONO', monto: '567.00', pedido },
].map(p => ({ ...p, createdAt: registroPago, recibidoPorId: null, confirmacion: p.metodo === 'EFECTIVO' || p.metodo === 'BONO' ? 'CONFIRMADO' : 'REPORTADO' }))
// #796: pedido que lee el clasificador (creado y entregado ese día: todo es venta de hoy).
const pedidoClasificable = {
  id: 'ped-1', fecha: pedido.fecha, estadoEntrega: 'ENTREGADO', total: 1726.0, entregadoAt: pedido.fecha, factura: null, abonos: [],
  pagos: pagos.map((g) => ({ id: g.id, createdAt: g.createdAt, monto: g.monto, correcciones: [], abonoEspejo: null })),
}
const pagoFind = vi.fn()
const ventas = [{ id: 'venta-sintetica', entregadoAt: pedido.fecha, origen: 'PEDIDO', estadoEntrega: 'ENTREGADO', total: 500, totalPagado: 120, saldo: 380, cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }]
const tx = {
  correccionGasto: { findMany: vi.fn(async () => []) },
  embarque: { findMany: vi.fn(async () => []) },
  ajusteInventario: { groupBy: vi.fn(async () => []) },
  pedido: { findMany: vi.fn(async ({ where, select }: { where: { estadoEntrega?: unknown }; select?: { pagos?: unknown } }) => select?.pagos ? [pedidoClasificable] : typeof where.estadoEntrega === 'string' ? [] : ventas), groupBy: vi.fn(async () => []) },
  produccion: { findMany: vi.fn(async () => []) },
  cierreDia: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  config: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => ({ valor: '50000', updatedAt: registroPago })) },
  gasto: { aggregate: vi.fn(async () => ({ _sum: { monto: 0 } })), groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []) },
  notaCredito: { findMany: vi.fn(async () => []) }, factura: { findMany: vi.fn(async () => []) },
  cliente: { count: vi.fn(async () => 0) }, descuentoRepartidor: { findMany: vi.fn(async () => []) },
  abonoDeuda: { findMany: vi.fn(async () => []) }, // #570: abonos de deudas de trabajadores del día
  pago: { findMany: pagoFind, aggregate: vi.fn(async () => ({ _count: 0, _sum: { monto: 0 } })) },
} as unknown as Prisma.TransactionClient

beforeEach(() => {
  vi.clearAllMocks()
  pagoFind.mockImplementation(async ({ where }: { where: { confirmacion?: string } }) => where.confirmacion ? [] : pagos)
})

describe('cierre: ventas y caja mantienen sus fuentes', () => {
  it('suma cuatro medios de dinero nuevo y conserva BONO como crédito aplicado', async () => {
    const { cierre } = await construirResumenCierre(tx, '2026-03-10')
    expect(cierre.baseArqueo).toEqual({ valor: 50000, actualizadaAt: registroPago.toISOString() })
    expect(cierre.huellaEfectivo).toMatch(/^[a-f0-9]{64}$/)
    expect(cierre).toMatchObject({ efectivo: 123.1, transferencia: 234.2, nequi: 345.3, daviplata: 456.4, bono: 567, cobrado: 120, totalVentas: 500, fiado: 380 })
    // El BONO de 567 se conserva en el detalle, pero no entró dinero de nuevo.
    expect(cierre.cobroVentasHoy).toBeCloseTo(1159, 2)
    expect(cierre.cobroDigitalHoy).toBeCloseTo(1035.9, 2)
    // #631: el desglose explica la misma cifra (todo es venta de hoy) y cuadra.
    expect(cierre.desgloseCobros.total).toBeCloseTo(1159, 2)
    expect(cierre.desgloseCobros.digital).toBeCloseTo(1035.9, 2)
    expect(cierre.desgloseCobros.ventasHoy.porMetodo).toEqual({ TRANSFERENCIA: 234.2, NEQUI: 345.3, DAVIPLATA: 456.4 })
    expect(cierre.desgloseCobros.cuadra).toBe(true)
    expect(cierre.desgloseCobros.detallePagosReporte).toHaveLength(4)
    expect(cierre.desgloseCobros.detallePagosReporte).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'g1', cliente: 'Tienda Sintética', fecha: registroPago.toISOString(), confirmacion: 'CONFIRMADO', origen: 'ENTREGA', monto: 123.1 })]))
  })
  it('consulta los cobros por registro en Bogotá con límite exclusivo del día siguiente', async () => {
    await construirResumenCierre(tx, '2026-03-10')
    expect(pagoFind).toHaveBeenCalledWith({
      where: {
        createdAt: { gte: new Date('2026-03-10T05:00:00Z'), lt: new Date('2026-03-11T05:00:00Z') },
        regularizacionId: null, pedido: { estadoEntrega: { notIn: ['CANCELADO', 'ANULADO'] } },
      }, select: { id: true, pedidoId: true, metodo: true, monto: true, confirmacion: true, recibidoPorId: true, createdAt: true, pedido: { select: { fecha: true, numero: true, clienteId: true, negocioId: true, negocio: { select: { nombre: true } }, cliente: { select: { nombre: true, apellido: true } } } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
  })
  it('no inventa cobros cuando no hay movimientos de pago', async () => {
    pagoFind.mockResolvedValue([])
    const { cierre } = await construirResumenCierre(tx, '2026-03-10')
    expect(cierre.cobroVentasHoy).toBe(0)
    expect(cierre.cobrado).toBe(120)
  })
})
