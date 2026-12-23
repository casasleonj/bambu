// @tests #1029 HU-03-B — el cierre guarda el último conteo menos lo que salió después de contar; si no cuadra, cierra con
// justificación y abre un caso para revisar. Handlers y PostgreSQL reales; datos sintéticos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, registrarBaseDia } from './setup'
import { todayInBogota, startOfDayInBogota } from '@/lib/date-helpers'

const actor = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async () => ({ user: actor })),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => {}) }))

import { GET as leerCierre, POST as cerrar } from '@/app/api/cierre/route'
import { conConteosReporte } from './conteos-reporte-fixture'

// Las operaciones sintéticas solo necesitan orden temporal dentro de una misma jornada.
// Milisegundos desde medianoche: no cruzan de día ni inventan ventas futuras al ejecutar CI de madrugada.
let DIA: string
const instante = (ms: number) => new Date(+startOfDayInBogota(DIA) + ms)
const post = (body: unknown) => new NextRequest('http://localhost/api/cierre', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(conConteosReporte(body)),
})
const payload = (agua: number, extra: Record<string, unknown> = {}) => ({
  fecha: DIA, baseDia: 50000, salarios: 0, stockIniAgua: 50, prodAgua: 400, stockFinAgua: agua,
  stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0, sinProduccion: false, reporte: JSON.stringify({ arqueo: { 50000: 1 } }), ...extra,
})

let selladorId: string
async function venta(agua: number, cuando: Date) {
  const cliente = await testPrisma.cliente.create({ data: { nombre: `Sintético ${randomUUID()}`, telefono: randomUUID(), direccion: 'Prueba', activo: true } })
  await testPrisma.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: cuando, entregadoAt: cuando,
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 10000, saldo: 10000, totalPagado: 0, cPacaAguaEnt: agua,
  } })
}
async function produccion(conteo: number, conteoAt: Date) {
  await testPrisma.produccion.create({ data: {
    fecha: startOfDayInBogota(DIA), turno: 'MANANA', trabajadorId: selladorId, comSellTotal: 0, createdAt: conteoAt,
    items: { create: [
      { producto: 'PACA_AGUA', conteoA: 400, conteoB: 400, producido: 400, stockIni: 50, comSellador: 0, stockFinFisico: conteo, conteoFinalAt: conteoAt },
      { producto: 'PACA_HIELO', conteoA: 0, conteoB: 0, producido: 0, comSellador: 0, stockFinFisico: 0, conteoFinalAt: conteoAt },
    ] },
  } })
}

describe('#1029 HU-03-B — inventario calculado en el cierre', () => {
  beforeAll(async () => {
    await resetAndSeed(); actor.id = (await getAdminUser()).id
    selladorId = (await testPrisma.trabajador.create({ data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 } })).id
  })
  beforeEach(async () => {
    DIA = todayInBogota()
    await testPrisma.cierreDia.deleteMany({})
    await testPrisma.ajusteInventario.deleteMany({})
    await testPrisma.responsibilityCase.deleteMany({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })
    await testPrisma.produccionItem.deleteMany({})
    await testPrisma.produccion.deleteMany({})
    await testPrisma.pedido.deleteMany({})
    await testPrisma.config.upsert({ where: { clave: 'STOCK_INI_AGUA' }, update: { valor: '50' }, create: { clave: 'STOCK_INI_AGUA', valor: '50' } })
    await testPrisma.config.upsert({ where: { clave: 'STOCK_INI_HIELO' }, update: { valor: '0' }, create: { clave: 'STOCK_INI_HIELO', valor: '0' } })
    await registrarBaseDia(DIA, 50000)
  })
  afterAll(disconnect)

  it('el resumen muestra 100 contadas − 10 que salieron después = 90, y cierra cuadrado sin caso', async () => {
    await venta(350, instante(10))
    await produccion(100, instante(11))
    await venta(10, instante(12))
    const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
    const json = await res.json()
    const prod = json.data?.cierre?.produccion ?? json.cierre?.produccion
    const inv = json.data?.cierre?.inventario ?? json.cierre?.inventario
    expect(prod.stockFinAgua).toBe(90)
    expect(prod.stockFinContadoAgua).toBe(100)
    expect(inv.PACA_AGUA).toMatchObject({ conteo: 100, salidas: 10, entradas: 0, calculado: 90, valor: 90, esCalculado: true })
    const r = await cerrar(post(payload(90)))
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    const c = await testPrisma.cierreDia.findFirstOrThrow()
    expect(c.stockFinAgua).toBe(90)
    expect(await testPrisma.responsibilityCase.count({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })).toBe(0)
  })

  it('la pantalla manda el conteo viejo (100): 409 y no cierra', async () => {
    await venta(350, instante(10))
    await produccion(100, instante(11))
    await venta(10, instante(12))
    const r = await cerrar(post(payload(100)))
    expect(r.status).toBe(409)
    expect((await r.json()).error.code).toBe('INVENTARIO_CAMBIO')
    expect(await testPrisma.cierreDia.count()).toBe(0)
  })

  it('no cuadra: sin justificación 422; con justificación cierra y abre un caso a nombre del sellador', async () => {
    await venta(348, instante(10)) // esperado 92, calculado 90: faltan 2
    await produccion(100, instante(11))
    await venta(10, instante(12))
    const sin = await cerrar(post(payload(90)))
    expect(sin.status).toBe(422)
    expect((await sin.json()).error.code).toBe('JUSTIFICACION_INVENTARIO_REQUERIDA')
    const con = await cerrar(post(payload(90, { justificacionInventario: 'Dos rotas al cargar' })))
    expect(con.status, JSON.stringify(await con.clone().json())).toBe(201)
    const casos = await testPrisma.responsibilityCase.findMany({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })
    expect(casos).toHaveLength(1)
    expect(casos[0].trabajadorId).toBe(selladorId)
    expect(casos[0].estado).toBe('ABIERTA')
    expect(casos[0].descripcion).toContain('faltan 2')
    const c = await testPrisma.cierreDia.findFirstOrThrow()
    expect(c.stockFinAgua).toBe(90)
    expect(JSON.stringify(c.reporte)).toContain('Dos rotas al cargar')
  })

  it('da menos de cero: guarda 0, exige justificación y el caso guarda cuánto faltó', async () => {
    await produccion(5, instante(11))
    await venta(8, instante(12))
    // esperado: 50 + 400 − 8 = 442; calculado 5 − 8 = −3 → 0
    const r = await cerrar(post(payload(0, { justificacionInventario: 'No sabemos' })))
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    expect((await testPrisma.cierreDia.findFirstOrThrow()).stockFinAgua).toBe(0)
    const caso = await testPrisma.responsibilityCase.findFirstOrThrow({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })
    expect(caso.descripcion).toContain('−3')
  })
})
