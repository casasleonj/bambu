// @tests #1029 HU-03 — sin producción reportada ese día y sin «Ese día no se produjo», el servidor no cierra
// (422 PRODUCCION_FALTANTE). Handlers y PostgreSQL reales.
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
const payload = (extra: Record<string, unknown> = {}) => ({
  fecha: HOY, baseDia: 50000, salarios: 0, stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0,
  stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0, reporte: JSON.stringify({ arqueo: { 50000: 1 } }), ...extra,
})

describe('#1029 — el cierre exige producción reportada o «Ese día no se produjo» (servidor)', () => {
  beforeAll(async () => { await resetAndSeed(); actor.id = (await getAdminUser()).id })
  beforeEach(async () => {
    await testPrisma.cierreDia.deleteMany({})
    await testPrisma.produccionItem.deleteMany({})
    await testPrisma.produccion.deleteMany({})
    await registrarBaseDia(HOY, 50000)
  })
  afterAll(disconnect)

  it('sin producción y sin la marca NO cierra (422 PRODUCCION_FALTANTE) y no deja cierre', async () => {
    const res = await cerrar(request(payload({ sinProduccion: false })))
    expect(res.status).toBe(422)
    expect((await res.json()).error.code).toBe('PRODUCCION_FALTANTE')
    expect(await testPrisma.cierreDia.count()).toBe(0)
  })

  it('con «Ese día no se produjo» cierra', async () => {
    const res = await cerrar(request(payload({ sinProduccion: true })))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
  })

  it('con producción registrada ese día cierra', async () => {
    const s = await testPrisma.trabajador.create({
      data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
    })
    await testPrisma.produccion.create({ data: {
      fecha: startOfDayInBogota(HOY), turno: 'MANANA', trabajadorId: s.id, comSellTotal: 0,
      // #1207: con conteo final de agua y hielo (si falta, el cierre responde CONTEO_FINAL_FALTANTE).
      items: { create: [
        { producto: 'PACA_AGUA', conteoA: 0, conteoB: 0, producido: 0, comSellador: 0, stockFinFisico: 0 },
        { producto: 'PACA_HIELO', conteoA: 0, conteoB: 0, producido: 0, comSellador: 0, stockFinFisico: 0 },
      ] },
    } })
    const res = await cerrar(request(payload({ sinProduccion: false })))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
  })

  it('un cliente anterior que no declara la marca conserva el comportamiento previo', async () => {
    const res = await cerrar(request(payload()))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
  })
})
