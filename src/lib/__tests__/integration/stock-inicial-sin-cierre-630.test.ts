// @tests #630 F2-C — stock inicial cuando el día anterior no tiene cierre de caja. PostgreSQL y handlers reales;
// datos sintéticos (sin cantidades ni identificadores reales del incidente 24-nov).
//
// Decisión PO 13-dic-2026 (opción B): conteo final «del día» de Producción y, si no hay, cálculo teórico
// (último cierre + producción neta − entregas de los días sin cierre).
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
import { GET as previewProduccion } from '@/app/api/produccion/preview/route'
import { resolverStockInicial, resolverStockInicialDetallado } from '@/lib/stock-inicial'
import { dayInBogota, startOfDayInBogota } from '@/lib/date-helpers'

const dia = (atras: number) => dayInBogota(new Date(Date.now() - atras * 86_400_000))
let adminId: string

const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const sellador = () => testPrisma.trabajador.create({
  data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
})
const item = (producto: 'PACA_AGUA' | 'PACA_HIELO', n: number, fisico: number | null, extra: Record<string, number> = {}) =>
  ({ producto, conteoA: n, conteoB: n, stockFinFisico: fisico, ...extra })

async function producir(fecha: string, agua: number, fisicoAgua: number | null, alcance: 'DIA' | 'TURNO' | null, extra: Record<string, number> = {}) {
  const s = await sellador()
  const res = await crearProduccion(post({
    fecha, turno: 'MANANA', trabajadorId: s.id, obs: 'Prueba sintética #630 F2-C',
    items: [item('PACA_AGUA', agua, fisicoAgua, extra), item('PACA_HIELO', 0, fisicoAgua === null ? null : 0)],
    ...(alcance ? { conteoFinalAlcance: alcance } : {}),
  }))
  if (![200, 201].includes(res.status)) console.error('POST falló:', res.status, JSON.stringify(await res.json()).slice(0, 400))
  expect([200, 201]).toContain(res.status)
  const j = await res.json()
  return (j.produccion ?? j.data?.produccion) as { id: string }
}

async function cerrar(fecha: string, stockFinAgua: number) {
  await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(fecha), cerradoPor: adminId, stockFinAgua, stockFinHielo: 0 } })
}

/** Entrega real de pacas de agua (pedido ENTREGADO + evento con instante): la fuente de `unidadesEntregadasDelDia`. */
async function entregarAgua(fecha: string, cantidad: number) {
  const cliente = await testPrisma.cliente.findFirst({ select: { id: true } })
  const instante = new Date(startOfDayInBogota(fecha).getTime() + 10 * 3_600_000)
  const p = await testPrisma.pedido.create({
    data: {
      clienteId: cliente!.id, canal: 'DOMICILIO', origen: 'PEDIDO', estado: 'ENTREGADO',
      estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
      total: 1000, saldo: 1000, totalPagado: 0, fecha: startOfDayInBogota(fecha), entregadoAt: instante, cPacaAguaEnt: cantidad,
    },
  })
  await testPrisma.historial.create({
    data: {
      entidad: 'Pedido', registroId: p.id, accion: 'UPDATE', usuarioId: 'sistema', fecha: instante,
      datos: JSON.stringify({ accion: 'ENTREGA', consultaEntrega: {
        version: 1, fecha: instante.toISOString(), eventoEntregaId: randomUUID(), repartidorId: null,
        precisionFecha: 'INSTANTE', cantidades: [{ producto: 'PACA_AGUA', cantidad }],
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

const inicialAgua = async (fecha: string) => (await resolverStockInicial(testPrisma, startOfDayInBogota(fecha))).stockIniAgua

describe('#630 F2-C — stock inicial sin cierre del día anterior (opción B)', () => {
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

  it('incidente 24-nov: D−1 con conteo «del día» y sin cierre ⇒ el inicial de D es ese conteo, no el cierre de D−2', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await entregarAgua(d1, 10)
    await producir(d1, 30, 115, 'DIA') // teórico sería 100 + 30 − 10 = 120; el conteo dice 115
    expect(await inicialAgua(d)).toBe(115)
    const det = await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))
    expect(det.fuente.PACA_AGUA).toBe('CONTEO_DIA')
  })

  it('sin conteo «del día» (solo de turno o sin conteo) ⇒ cálculo teórico: cierre + producción neta − entregas', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await entregarAgua(d1, 10)
    await producir(d1, 30, 999, 'TURNO', { rotas: 2 }) // un conteo de turno no es ancla
    expect(await inicialAgua(d)).toBe(100 + (30 - 2) - 10)
    expect((await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))).fuente.PACA_AGUA).toBe('TEORICO')
  })

  it('día sin producción pero con entregas ⇒ cierre − entregas (antes se heredaba el cierre entero)', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await entregarAgua(d1, 7)
    expect(await inicialAgua(d)).toBe(93)
  })

  it('conteo «del día» de un día anterior + movimientos de los días siguientes sin cierre', async () => {
    const [d3, d2, d1, d] = [dia(4), dia(3), dia(2), dia(1)]
    await cerrar(d3, 100)
    await producir(d2, 10, 80, 'DIA') // conteo 80 cierra d2
    await entregarAgua(d2, 50) // ya está dentro del conteo de d2: no se vuelve a restar
    await producir(d1, 20, null, null)
    await entregarAgua(d1, 5)
    expect(await inicialAgua(d)).toBe(80 + 20 - 5)
    expect((await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))).fuente.PACA_AGUA).toBe('CONTEO_DIA_MAS_TEORICO')
  })

  it('con cierre del día anterior manda el cierre, aunque haya conteo «del día» (regla #545 intacta)', async () => {
    const [d1, d] = [dia(2), dia(1)]
    await producir(d1, 30, 115, 'DIA')
    await cerrar(d1, 118)
    expect(await inicialAgua(d)).toBe(118)
    expect((await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))).fuente.PACA_AGUA).toBe('CIERRE_PREVIO')
  })

  it('cero contado «del día» es un conteo real (no se confunde con «sin dato»)', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await producir(d1, 5, 0, 'DIA')
    expect(await inicialAgua(d)).toBe(0)
  })

  it('la vista previa y el alta de Producción de D usan el mismo inicial (ancla + neto previo del día, #645)', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await producir(d1, 30, 115, 'DIA')

    const prev = await previewProduccion(new NextRequest(`http://localhost/api/produccion/preview?fecha=${d}`))
    expect(prev.status).toBe(200)
    const pj = await prev.json()
    const datos = pj.data ?? pj
    expect(datos.stockIniAgua ?? datos.stockInicial?.stockIniAgua).toBe(115)

    const prod = await producir(d, 20, 135, 'DIA')
    const guardado = await testPrisma.produccionItem.findFirst({ where: { produccionId: prod.id, producto: 'PACA_AGUA' }, select: { stockIni: true } })
    expect(guardado?.stockIni).toBe(115)
  })

  it('sin cierre alguno se conserva el empalme por Config (no se inventa ancla)', async () => {
    await testPrisma.config.create({ data: { clave: 'STOCK_INI_AGUA', valor: '55' } })
    const d1 = dia(2)
    await producir(d1, 30, 70, 'DIA')
    const det = await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(dia(1)))
    expect(det.stockIniAgua).toBe(55)
    expect(det.fuente.PACA_AGUA).toBe('CONFIG')
  })
})
