// @tests #756 (dentro de #630) — inventario del tablero. PostgreSQL y handlers reales; datos sintéticos.
//
// Maquetas aprobadas por el PO el 13-dic-2026 («Aprobar como sugerí»):
// - Misma regla del inicial que Producción y Cierre (#630 F2-C, opción B) + lo producido neto del día − lo entregado.
// - Incluye botellones llenos (#618: Producción y Cierre ya los registran).
// - Días sin cierre: cifra estimada, con fecha del último cierre y días sin cerrar.
// - Cierre del día ya hecho: se muestra su conteo; no se vuelve a sumar lo del día.
// - Sin recorte a cero: un negativo queda a la vista.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST as crearProduccion } from '@/app/api/produccion/route'
import { fetchCurrentDashboardData, fetchDashboardDateRange } from '@/modules/dashboard'
import { dayInBogota, startOfDayInBogota } from '@/lib/date-helpers'

const dia = (atras: number) => dayInBogota(new Date(Date.now() - atras * 86_400_000))
let adminId: string

const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const sellador = () => testPrisma.trabajador.create({
  data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
})

async function producir(
  fecha: string,
  agua: number,
  opts: { fisicoAgua?: number | null; alcance?: 'DIA' | 'TURNO'; rotas?: number; botellones?: number } = {},
) {
  const s = await sellador()
  const fisico = opts.fisicoAgua ?? null
  const res = await crearProduccion(post({
    fecha, turno: 'MANANA', trabajadorId: s.id, obs: 'Prueba sintética #756',
    items: [
      { producto: 'PACA_AGUA', conteoA: agua, conteoB: agua, stockFinFisico: fisico, ...(opts.rotas ? { rotas: opts.rotas } : {}) },
      { producto: 'PACA_HIELO', conteoA: 0, conteoB: 0, stockFinFisico: fisico === null ? null : 0 },
    ],
    ...(opts.botellones ? { botellonesLlenados: opts.botellones } : {}),
    ...(opts.alcance ? { conteoFinalAlcance: opts.alcance } : {}),
  }))
  if (![200, 201].includes(res.status)) console.error('POST falló:', res.status, JSON.stringify(await res.json()).slice(0, 400))
  expect([200, 201]).toContain(res.status)
}

async function cerrar(fecha: string, stockFinAgua: number, stockFinBotellon: number | null = null) {
  await testPrisma.cierreDia.create({
    data: { fecha: startOfDayInBogota(fecha), cerradoPor: adminId, stockFinAgua, stockFinHielo: 0, stockFinBotellon },
  })
}

/** Entrega real (pedido ENTREGADO + evento con instante): la fuente única de `unidadesEntregadasDelDia`. */
async function entregar(fecha: string, producto: 'PACA_AGUA' | 'BOTELLON', cantidad: number) {
  const cliente = await testPrisma.cliente.findFirst({ select: { id: true } })
  const instante = new Date(startOfDayInBogota(fecha).getTime() + 10 * 3_600_000)
  const p = await testPrisma.pedido.create({
    data: {
      clienteId: cliente!.id, canal: 'DOMICILIO', origen: 'PEDIDO', estado: 'ENTREGADO',
      estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
      total: 1000, saldo: 1000, totalPagado: 0, fecha: startOfDayInBogota(fecha), entregadoAt: instante,
      ...(producto === 'PACA_AGUA' ? { cPacaAguaEnt: cantidad } : { cBotellonDomPed: cantidad, cBotellonDomEnt: cantidad }),
    },
  })
  await testPrisma.historial.create({
    data: {
      entidad: 'Pedido', registroId: p.id, accion: 'UPDATE', usuarioId: 'sistema', fecha: instante,
      datos: JSON.stringify({ accion: 'ENTREGA', consultaEntrega: {
        version: 1, fecha: instante.toISOString(), eventoEntregaId: randomUUID(), repartidorId: null,
        precisionFecha: 'INSTANTE', cantidades: [{ producto, cantidad }],
      } }),
    },
  })
}

async function limpiar() {
  await testPrisma.embarqueMovimiento.deleteMany({})
  await testPrisma.embarqueProducto.deleteMany({})
  await testPrisma.embarque.deleteMany({})
  await testPrisma.produccionItem.deleteMany({})
  await testPrisma.produccion.deleteMany({})
  await testPrisma.cierreDia.deleteMany({})
  await testPrisma.historial.deleteMany({ where: { entidad: 'Pedido' } })
  await testPrisma.pedidoItem.deleteMany({})
  await testPrisma.pedido.deleteMany({})
  await testPrisma.config.deleteMany({ where: { clave: { in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO', 'STOCK_INI_BOTELLON', 'STOCK_ESTIMADO_HOY'] } } })
}

describe('#756 — inventario del tablero', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(disconnect)
  beforeEach(async () => {
    await limpiar()
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
  })

  it('0 días sin cierre: cierre de ayer + producción neta de hoy − entregas de hoy', async () => {
    await cerrar(dia(1), 100)
    await producir(dia(0), 12, { rotas: 2 })
    await entregar(dia(0), 'PACA_AGUA', 3)
    const d = await fetchCurrentDashboardData()
    expect(d.stock.agua).toBe(107)
    expect(d.inventario?.modo).toBe('AL_DIA')
    expect(d.inventario?.ultimoCierreDia).toBe(dia(1))
    expect(d.inventario?.diasSinCierre).toEqual([])
  })

  it('ejemplo del issue: cierre 100, luego +20 −10, luego −5, hoy −3 ⇒ 102 (antes 97)', async () => {
    await cerrar(dia(3), 100)
    await producir(dia(2), 20)
    await entregar(dia(2), 'PACA_AGUA', 10)
    await entregar(dia(1), 'PACA_AGUA', 5)
    await entregar(dia(0), 'PACA_AGUA', 3)
    const d = await fetchCurrentDashboardData()
    expect(d.stock.agua).toBe(102)
    expect(d.inventario?.modo).toBe('ESTIMADO')
    expect(d.inventario?.ultimoCierreDia).toBe(dia(3))
    expect(d.inventario?.diasSinCierre).toEqual([dia(2), dia(1)])
    expect(d.inventario?.fuente.PACA_AGUA).toBe('TEORICO')
  })

  it('1 día sin cierre: también suma y resta los movimientos de ese día', async () => {
    await cerrar(dia(2), 100)
    await producir(dia(1), 20)
    await entregar(dia(1), 'PACA_AGUA', 4)
    await entregar(dia(0), 'PACA_AGUA', 1)
    const d = await fetchCurrentDashboardData()
    expect(d.stock.agua).toBe(115)
    expect(d.inventario?.diasSinCierre).toEqual([dia(1)])
  })

  it('conteo final «del día» en Producción sin cierre: ese conteo es la base (opción B)', async () => {
    await cerrar(dia(2), 100)
    await producir(dia(1), 20, { fisicoAgua: 110, alcance: 'DIA' })
    await entregar(dia(0), 'PACA_AGUA', 3)
    const d = await fetchCurrentDashboardData()
    expect(d.stock.agua).toBe(107)
    expect(d.inventario?.fuente.PACA_AGUA).toBe('CONTEO_DIA')
    expect(d.inventario?.conteoDiaDe).toBe(dia(1))
  })

  it('cierre de hoy ya hecho: se muestra su conteo y no se vuelve a sumar lo de hoy', async () => {
    await cerrar(dia(1), 100)
    await producir(dia(0), 10)
    await entregar(dia(0), 'PACA_AGUA', 3)
    await cerrar(dia(0), 105)
    const d = await fetchCurrentDashboardData()
    expect(d.stock.agua).toBe(105)
    expect(d.inventario?.modo).toBe('CONTADO_CIERRE')
    expect(d.inventario?.ultimoCierreDia).toBe(dia(0))
  })

  it('sin recorte a cero: si se entregó más de lo registrado, el negativo queda a la vista', async () => {
    await cerrar(dia(1), 2)
    await entregar(dia(0), 'PACA_AGUA', 5)
    const d = await fetchCurrentDashboardData()
    expect(d.stock.agua).toBe(-3)
    expect(d.inventario?.agua).toBe(-3)
  })

  it('botellones llenos: inicial del cierre + llenados de hoy − entregados de hoy', async () => {
    await cerrar(dia(1), 50, 10)
    await producir(dia(0), 0, { botellones: 6 })
    await entregar(dia(0), 'BOTELLON', 4)
    const d = await fetchCurrentDashboardData()
    expect(d.inventario?.botellon).toBe(12)
  })

  it('rango de un día pasado con cierre: muestra el conteo de ese cierre, no el último global', async () => {
    await cerrar(dia(2), 100)
    await cerrar(dia(1), 90)
    await entregar(dia(0), 'PACA_AGUA', 7)
    const d = await fetchDashboardDateRange(dia(2))
    expect(d.stock.agua).toBe(100)
    expect(d.inventario?.modo).toBe('CONTADO_CIERRE')
    expect(d.inventario?.dia).toBe(dia(2))
  })
})
