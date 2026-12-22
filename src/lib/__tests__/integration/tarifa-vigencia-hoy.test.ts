// @tests cambio de tarifa o rol que rige desde hoy (decisión PO 2026-12-19). PostgreSQL real, handler REAL del PUT de trabajadores.
// Caso real: un empacador ($120) pasa a sellador ($310) a media tarde, con su producción del día ya guardada.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('next/cache', () => ({ unstable_cache: (f: unknown) => f, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma as db, resetAndSeed, disconnect, getAdminUser } from './setup'
import { PUT } from '@/app/api/trabajadores/[id]/route'
import { resolverTarifaProduccion } from '@/lib/produccion-tarifa'
import { diaVigenciaNormal } from '@/lib/comision-tarifa-version'
import { comisionSelladoresDia } from '@/lib/comision-pagada'
import { startOfDayBogota, endOfDayBogota } from '@/lib/dates'

let adminId: string
const HOY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const MANANA = diaVigenciaNormal(new Date())
const T310 = { comPacaAgua: 310, comPacaHielo: 310, comBotellon: 310 }
const editar = (id: string, body: unknown) => PUT(new NextRequest(`http://localhost/api/trabajadores/${id}`, {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id }) })

async function empacador() {
  return db.trabajador.create({ data: { nombre: `Empacador QA ${randomUUID()}`, rol: 'EMPACADOR', tipoPago: 'COMISION', usaMoto: false,
    comPacaAgua: 120, comPacaHielo: 120, comBotellon: 120 } })
}
/** Producción de hoy guardada con $120: 209 pacas de agua y 2 botellones ($25.320). */
async function produccionDeHoy(trabajadorId: string) {
  return db.produccion.create({ data: {
    fecha: startOfDayBogota(HOY), turno: 'MANANA', trabajadorId, comSellTotal: 25_320,
    items: { create: [
      { producto: 'PACA_AGUA', conteoA: 209, conteoB: 209, producido: 209, comSellador: 25_080 },
      { producto: 'PACA_HIELO', conteoA: 0, conteoB: 0, producido: 0, comSellador: 0 },
      { producto: 'BOTELLON', conteoA: 2, conteoB: 2, producido: 2, comSellador: 240 },
    ] },
  } })
}
const tarifaDe = (id: string, dia: string) => resolverTarifaProduccion(db, id, dia, { comPacaAgua: 0, comPacaHielo: 0, comBotellon: 0 })
const comisionDeHoy = async (id: string) =>
  (await comisionSelladoresDia(db, HOY, startOfDayBogota(HOY), endOfDayBogota(HOY))).find((f) => f.trabajadorId === id)

describe('cambio de tarifa o rol que rige desde hoy (PostgreSQL real)', () => {
  beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id })
  afterAll(async () => { await disconnect() })
  beforeEach(() => { mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00Z' }) })

  it('sin producción hoy: el cambio se guarda directo y rige desde hoy', async () => {
    const t = await empacador()
    const res = await editar(t.id, { rol: 'SELLADOR', ...T310 })
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(await tarifaDe(t.id, HOY)).toMatchObject({ origen: 'VERSION', comPacaAgua: 310, fechaVigencia: HOY })
  })

  it('con producción guardada hoy: pide confirmar (409) y no guarda nada', async () => {
    const t = await empacador()
    await produccionDeHoy(t.id)
    const res = await editar(t.id, { rol: 'SELLADOR', ...T310 })
    expect(res.status).toBe(409)
    const { error } = await res.json()
    expect(error.code).toBe('CONFIRMAR_VIGENCIA_TARIFA')
    expect(error.vigenciaTarifa).toMatchObject({ comisionAntes: 25_320, comisionDespues: 65_410, permiteHoy: true, requiereConfirmacion: true })
    const guardado = await db.trabajador.findUniqueOrThrow({ where: { id: t.id } })
    expect(guardado.rol).toBe('EMPACADOR')
    expect(Number(guardado.comPacaAgua)).toBe(120)
    expect(await db.comisionTarifaVersion.count({ where: { trabajadorId: t.id } })).toBe(1)
  })

  it('«Aplicar desde hoy»: la producción de hoy se recalcula y el cierre muestra $65.410', async () => {
    const t = await empacador()
    const p = await produccionDeHoy(t.id)
    const res = await editar(t.id, { rol: 'SELLADOR', ...T310, vigenciaTarifa: 'HOY' })
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    const prod = await db.produccion.findUniqueOrThrow({ where: { id: p.id }, include: { items: true } })
    expect(Number(prod.comSellTotal)).toBe(65_410)
    expect(Object.fromEntries(prod.items.map((i) => [i.producto, Number(i.comSellador)]))).toEqual({ PACA_AGUA: 64_790, PACA_HIELO: 0, BOTELLON: 620 })
    expect(await tarifaDe(t.id, HOY)).toMatchObject({ comPacaAgua: 310, fechaVigencia: HOY })
    expect(await tarifaDe(t.id, MANANA)).toMatchObject({ comPacaAgua: 310 })
    expect(await comisionDeHoy(t.id)).toMatchObject({ total: 65_410, pendiente: 65_410 })
  })

  it('«Desde mañana»: lo de hoy queda igual y la tarifa nueva rige mañana', async () => {
    const t = await empacador()
    const p = await produccionDeHoy(t.id)
    const res = await editar(t.id, { rol: 'SELLADOR', ...T310, vigenciaTarifa: 'MANANA' })
    expect(res.status).toBe(200)
    expect(Number((await db.produccion.findUniqueOrThrow({ where: { id: p.id } })).comSellTotal)).toBe(25_320)
    expect(await tarifaDe(t.id, HOY)).toMatchObject({ comPacaAgua: 120 })
    expect(await tarifaDe(t.id, MANANA)).toMatchObject({ comPacaAgua: 310, fechaVigencia: MANANA })
  })

  it('ya pagado y la tarifa sube: aplica desde hoy y la diferencia queda pendiente; lo pagado no cambia', async () => {
    const t = await empacador()
    await produccionDeHoy(t.id)
    const pago = await db.pagoComisionRepartidor.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(HOY), monto: 25_320, concepto: 'PRODUCCION', metodo: 'EFECTIVO' } })
    const res = await editar(t.id, { rol: 'SELLADOR', ...T310, vigenciaTarifa: 'HOY' })
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    expect(await comisionDeHoy(t.id)).toMatchObject({ total: 65_410, pagado: 25_320, pendiente: 40_090 })
    expect(Number((await db.pagoComisionRepartidor.findUniqueOrThrow({ where: { id: pago.id } })).monto)).toBe(25_320)
  })

  it('ya pagado más de lo que daría la tarifa nueva: «desde hoy» se rechaza y no cambia nada', async () => {
    const t = await empacador()
    const p = await produccionDeHoy(t.id)
    await db.pagoComisionRepartidor.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(HOY), monto: 25_320, concepto: 'PRODUCCION', metodo: 'EFECTIVO' } })
    const res = await editar(t.id, { comPacaAgua: 100, comPacaHielo: 100, comBotellon: 100, vigenciaTarifa: 'HOY' })
    expect(res.status).toBe(409)
    expect((await res.json()).error.vigenciaTarifa).toMatchObject({ permiteHoy: false, motivoSoloManana: 'PAGADO_SUPERA' })
    expect(Number((await db.trabajador.findUniqueOrThrow({ where: { id: t.id } })).comPacaAgua)).toBe(120)
    expect(Number((await db.produccion.findUniqueOrThrow({ where: { id: p.id } })).comSellTotal)).toBe(25_320)
  })

  it('un cambio «desde mañana» y luego otro «desde hoy» el mismo día: mañana rige el último', async () => {
    const t = await empacador()
    expect((await editar(t.id, { rol: 'SELLADOR', comPacaAgua: 300, comPacaHielo: 300, comBotellon: 300, vigenciaTarifa: 'MANANA' })).status).toBe(200)
    expect((await editar(t.id, { ...T310, vigenciaTarifa: 'HOY' })).status).toBe(200)
    expect(await tarifaDe(t.id, HOY)).toMatchObject({ comPacaAgua: 310 })
    expect(await tarifaDe(t.id, MANANA)).toMatchObject({ comPacaAgua: 310 })
  })

  it('una edición directa en la base (sin la marca) conserva la regla anterior: rige mañana', async () => {
    const t = await empacador()
    await db.trabajador.update({ where: { id: t.id }, data: { comPacaAgua: 310 } })
    expect(await tarifaDe(t.id, HOY)).toMatchObject({ comPacaAgua: 120 })
    expect(await tarifaDe(t.id, MANANA)).toMatchObject({ comPacaAgua: 310 })
  })

  it('un valor de vigencia desconocido se rechaza con 400', async () => {
    const t = await empacador()
    expect((await editar(t.id, { ...T310, vigenciaTarifa: 'AYER' })).status).toBe(400)
  })
})
