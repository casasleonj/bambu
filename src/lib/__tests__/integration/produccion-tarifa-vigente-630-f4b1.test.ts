// @tests #630 F4B-1 — comisión de producción con la tarifa vigente en la fecha del registro + roles Empacador/Entubador.
// Handlers y PostgreSQL reales; datos sintéticos.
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
import { GET as listarProduccion, POST as crearProduccion } from '@/app/api/produccion/route'
import { PUT as editarProduccion } from '@/app/api/produccion/[id]/route'
import { POST as crearTrabajador } from '@/app/api/trabajadores/route'

let adminId: string
const json = { 'Content-Type': 'application/json' }
const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', { method: 'POST', headers: json, body: JSON.stringify(body) })
const put = (id: string, body: unknown) => new NextRequest(`http://localhost/api/produccion/${id}`, { method: 'PUT', headers: json, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const diaBogota = (restarDias = 0) => new Date(Date.now() - restarDias * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

const trabajador = (rol: string, com: number) => testPrisma.trabajador.create({
  data: { nombre: `${rol} ${randomUUID()}`, rol, tipoPago: 'COMISION', comPacaAgua: com, comPacaHielo: com, comBotellon: com },
})
const itemsDe = (id: string) => testPrisma.produccionItem.findMany({ where: { produccionId: id }, orderBy: { producto: 'asc' } })
const comAgua = async (id: string) => Number((await itemsDe(id)).find(i => i.producto === 'PACA_AGUA')!.comSellador)

async function limpiar() {
  await testPrisma.produccionItem.deleteMany({})
  await testPrisma.produccion.deleteMany({})
  await testPrisma.cierreDia.deleteMany({})
  await testPrisma.config.deleteMany({ where: { clave: { in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO', 'STOCK_INI_BOTELLON', 'STOCK_ESTIMADO_HOY'] } } })
}

describe('#630 F4B-1 — tarifa vigente en la fecha y roles de producción', () => {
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

  const items = (agua: number, extra: Record<string, unknown> = {}) => [
    { producto: 'PACA_AGUA', producido: agua, ...extra }, { producto: 'PACA_HIELO', producido: 0 },
  ]

  it('A · alta: usa la tarifa vigente hoy (200), no la nueva que rige desde mañana (330)', async () => {
    const s = await trabajador('SELLADOR', 200)
    await testPrisma.trabajador.update({ where: { id: s.id }, data: { comPacaAgua: 330 } }) // el ledger la hace regir mañana
    const res = await crearProduccion(post({ turno: 'MANANA', trabajadorId: s.id, items: items(10) }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(await comAgua(body.produccion.id)).toBe(2000)
    expect(body.tarifaComision).toMatchObject({ origen: 'VERSION', comPacaAgua: 200 })
  })

  it('B · corrección: sigue con la tarifa de esa fecha aunque la actual haya cambiado', async () => {
    const s = await trabajador('SELLADOR', 200)
    const id = (await (await crearProduccion(post({ turno: 'MANANA', trabajadorId: s.id, items: items(10) }))).json()).produccion.id as string
    await testPrisma.trabajador.update({ where: { id: s.id }, data: { comPacaAgua: 500 } })
    const reg = await testPrisma.produccion.findUniqueOrThrow({ where: { id } })
    const res = await editarProduccion(put(id, { expectedUpdatedAt: reg.updatedAt.toISOString(), items: [{ producto: 'PACA_AGUA', producido: 20 }, { producto: 'PACA_HIELO', producido: 0 }] }), ctx(id))
    const cuerpoPut = await res.json()
    expect(res.status, JSON.stringify(cuerpoPut)).toBe(200)
    expect(await comAgua(id)).toBe(4000) // 20 × 200, no 20 × 500
    expect(cuerpoPut.tarifaComision).toMatchObject({ origen: 'VERSION', comPacaAgua: 200 })
  })

  it('C · un día sin tarifa registrada usa la actual y lo informa (sin inventar historia)', async () => {
    const s = await trabajador('SELLADOR', 330)
    const res = await crearProduccion(post({ turno: 'MANANA', trabajadorId: s.id, fecha: diaBogota(5), items: items(10) }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(await comAgua(body.produccion.id)).toBe(3300)
    expect(body.tarifaComision).toEqual({ origen: 'ACTUAL' })
  })

  it('D · el historial informa la tarifa de cada registro (versión o actual)', async () => {
    const s = await trabajador('SELLADOR', 200)
    await crearProduccion(post({ turno: 'MANANA', trabajadorId: s.id, items: items(10) }))
    await crearProduccion(post({ turno: 'TARDE', trabajadorId: s.id, fecha: diaBogota(4), items: items(5) }))
    const res = await listarProduccion(new NextRequest(`http://localhost/api/produccion?desde=${diaBogota(10)}&hasta=${diaBogota(0)}`))
    const cuerpo = await res.json()
    const reg = cuerpo.data?.produccion ?? cuerpo.produccion ?? cuerpo.data
    const porTurno = Object.fromEntries((reg as Array<{ turno: string; tarifaComision: { origen: string } }>).map(r => [r.turno, r.tarifaComision.origen]))
    expect(porTurno).toEqual({ MANANA: 'VERSION', TARDE: 'ACTUAL' })
  })

  it('E · un Empacador o Entubador no registra producción como sellador (la cifra la declara el sellador)', async () => {
    for (const rol of ['EMPACADOR', 'ENTUBADOR']) {
      const t = await trabajador(rol, 100)
      const res = await crearProduccion(post({ turno: 'MANANA', trabajadorId: t.id, items: items(10) }))
      expect(res.status).toBe(400)
    }
    expect(await testPrisma.produccion.count()).toBe(0)
  })

  it('F · se puede crear un Empacador y un Entubador con sus tarifas; el ledger registra su alta', async () => {
    for (const rol of ['EMPACADOR', 'ENTUBADOR']) {
      const res = await crearTrabajador(new NextRequest('http://localhost/api/trabajadores', {
        method: 'POST', headers: json,
        body: JSON.stringify({ nombre: `${rol} ${randomUUID()}`, rol, tipoPago: 'COMISION', comPacaAgua: 100, comPacaHielo: 90, comBotellon: 80 }),
      }))
      expect(res.status).toBe(201)
      const cuerpo = await res.json()
      const t = cuerpo.data?.trabajador ?? cuerpo.trabajador ?? cuerpo.data ?? cuerpo
      const fila = await testPrisma.trabajador.findUniqueOrThrow({ where: { id: t.id } })
      expect([fila.rol, Number(fila.comPacaAgua), Number(fila.comPacaHielo), Number(fila.comBotellon)]).toEqual([rol, 100, 90, 80])
      const versiones = await testPrisma.comisionTarifaVersion.findMany({ where: { trabajadorId: t.id } })
      expect(versiones).toHaveLength(1)
      expect(versiones[0].origen).toBe('ALTA')
    }
  })

  it('G · un rol inexistente sigue rechazándose', async () => {
    const res = await crearTrabajador(new NextRequest('http://localhost/api/trabajadores', {
      method: 'POST', headers: json, body: JSON.stringify({ nombre: 'X', rol: 'OPERARIO' }),
    }))
    expect(res.status).toBe(400)
  })
})
