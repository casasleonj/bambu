// @tests #1207 — con producción pero sin conteo final de agua o hielo, el servidor no cierra (422 CONTEO_FINAL_FALTANTE)
// y no guarda 0 en su lugar. Handlers y PostgreSQL reales.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, registrarBaseDia } from './setup'
import { todayStringBogota } from '@/lib/dates'
import { startOfDayInBogota } from '@/lib/date-helpers'

const actor = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async () => ({ user: actor })),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => {}) }))

import { POST as cerrar } from '@/app/api/cierre/route'
import { conConteosReporte } from './conteos-reporte-fixture'

const HOY = todayStringBogota()
const request = (body: unknown) => new NextRequest('http://localhost/api/cierre', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(conConteosReporte(body)),
})
// La pantalla vieja mandaba 0 donde no había conteo: el servidor no debe aceptarlo.
const payload = () => ({
  fecha: HOY, baseDia: 50000, salarios: 0, stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0,
  stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0, sinProduccion: false, reporte: JSON.stringify({ arqueo: { 50000: 1 } }),
})

async function produccion(finAgua: number | null, finHielo: number | null) {
  const s = await testPrisma.trabajador.create({
    data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
  })
  await testPrisma.produccion.create({ data: {
    fecha: startOfDayInBogota(HOY), turno: 'MANANA', trabajadorId: s.id, comSellTotal: 0,
    items: { create: [
      { producto: 'PACA_AGUA', conteoA: 0, conteoB: 0, producido: 0, comSellador: 0, stockFinFisico: finAgua },
      { producto: 'PACA_HIELO', conteoA: 0, conteoB: 0, producido: 0, comSellador: 0, stockFinFisico: finHielo },
    ] },
  } })
}

describe('#1207 — el cierre exige el conteo final de la producción (servidor)', () => {
  beforeAll(async () => { await resetAndSeed(); actor.id = (await getAdminUser()).id })
  beforeEach(async () => {
    await testPrisma.cierreDia.deleteMany({})
    await testPrisma.produccionItem.deleteMany({})
    await testPrisma.produccion.deleteMany({})
    await registrarBaseDia(HOY, 50000)
  })
  afterAll(disconnect)

  it('sin conteo final de agua NO cierra (422 CONTEO_FINAL_FALTANTE) y no deja cierre', async () => {
    await produccion(null, 0)
    const res = await cerrar(request(payload()))
    expect(res.status).toBe(422)
    expect((await res.json()).error.code).toBe('CONTEO_FINAL_FALTANTE')
    expect(await testPrisma.cierreDia.count()).toBe(0)
  })

  it('la última producción decide: si la última no trae conteo, no cierra aunque la primera sí', async () => {
    await produccion(10, 5)
    await produccion(null, null)
    const res = await cerrar(request(payload()))
    expect(res.status).toBe(422)
  })

  it('con conteo final completo (0 incluido) cierra', async () => {
    await produccion(0, 0)
    const res = await cerrar(request(payload()))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
  })
})
