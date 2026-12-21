// @tests Refs #630 — «el sellador reparte» con monto por paca (opcional): se guarda el monto, la oficina sigue pagando todo al
// sellador (comisión de los ayudantes en 0) y el cierre le muestra cuánto le toca a cada uno. Handlers y PostgreSQL reales.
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
import { GET as leerEquipos } from '@/app/api/produccion/equipos/route'
import { GET as resumenCierre } from '@/app/api/cierre/route'
import { todayStringBogota } from '@/lib/dates'

const HOY = todayStringBogota()
let adminId: string
const pedir = (method: string, url: string, body?: unknown) => new NextRequest(`http://localhost${url}`, {
  method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const persona = (rol: 'SELLADOR' | 'EMPACADOR' | 'ENTUBADOR', nombre: string) => testPrisma.trabajador.create({
  data: { nombre: `${nombre} ${randomUUID().slice(0, 6)}`, rol, tipoPago: 'COMISION', comPacaAgua: rol === 'SELLADOR' ? 500 : 0, comPacaHielo: rol === 'SELLADOR' ? 400 : 0, comBotellon: rol === 'SELLADOR' ? 330 : 0 },
})
const item = (producto: 'PACA_AGUA' | 'PACA_HIELO', n: number) => ({ producto, conteoA: n, conteoB: n, stockFinFisico: 0 })
const producir = (selladorId: string, turno: string, equipo?: unknown) => crearProduccion(pedir('POST', '/api/produccion', {
  turno, trabajadorId: selladorId, items: [item('PACA_AGUA', 300), item('PACA_HIELO', 100)], botellonesLlenados: 10, obs: 'Prueba sintética',
  ...(equipo ? { equipo } : {}),
}))
const filaCierre = async (id: string) => {
  const c = (await (await resumenCierre(new NextRequest(`http://localhost/api/cierre?fecha=${HOY}`))).json()).cierre
  return c.comisionesAuto.selladores.find((x: { trabajadorId: string }) => x.trabajadorId === id)
}

describe('Refs #630 — reparto informativo del sellador', () => {
  beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id })
  beforeEach(() => mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' }))
  afterAll(disconnect)

  it('guarda los montos, la oficina le paga todo al sellador y el cierre trae el reparto', async () => {
    const s = await persona('SELLADOR', 'Jose')
    const ana = await persona('EMPACADOR', 'Ana')
    const luis = await persona('ENTUBADOR', 'Luis')
    const res = await producir(s.id, 'MANANA', { formaPago: 'SELLADOR', participantes: [
      { trabajadorId: ana.id, empaco: true, entubo: false, montoPorPaca: 100, extraPorPaca: 0 },
      { trabajadorId: luis.id, empaco: false, entubo: true, montoPorPaca: 0, extraPorPaca: 0 },
    ] })
    expect(res.status).toBe(201)
    const filas = await testPrisma.produccionParticipante.findMany({ where: { produccion: { trabajadorId: s.id } }, orderBy: { createdAt: 'asc' } })
    expect(filas.map((f) => [Number(f.montoPacaAgua), Number(f.montoPacaHielo), Number(f.comision)])).toEqual([[100, 100, 0], [0, 0, 0]])
    // 300 agua × 500 + 100 hielo × 400 + 10 botellones × 330 = 193.300; Ana 100 × 400 pacas = 40.000; Luis sin monto.
    expect(await filaCierre(s.id)).toMatchObject({
      total: 193_300, pendiente: 193_300, equipo: { papel: 'SELLADOR', oficinaPaga: false },
      reparto: { queda: 153_300, incompleto: true, partes: [
        { trabajadorId: ana.id, monto: 40_000, incompleto: false },
        { trabajadorId: luis.id, monto: null, incompleto: true },
      ] },
    })
    expect(await filaCierre(ana.id)).toBeUndefined()
    expect(await filaCierre(luis.id)).toBeUndefined()
  })

  it('no deja guardar si los montos pasan del total del equipo', async () => {
    const s = await persona('SELLADOR', 'Raúl')
    const ana = await persona('EMPACADOR', 'Ana')
    const res = await producir(s.id, 'TARDE', { formaPago: 'SELLADOR', participantes: [{ trabajadorId: ana.id, empaco: true, entubo: false, montoPorPaca: 600, extraPorPaca: 0 }] })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect((await res.json()).error.code).toBe('REPARTO_SUPERA_TOTAL')
    expect(await testPrisma.produccion.count({ where: { trabajadorId: s.id } })).toBe(0)
  })

  it('sugiere para el reparto lo del último turno y, la primera vez, la tarifa de Trabajadores; la oficina no usa esa sugerencia', async () => {
    const s = await persona('SELLADOR', 'Carlos')
    const ana = await persona('EMPACADOR', 'Ana')
    const nuevo = await testPrisma.trabajador.create({ data: { nombre: `Pablo ${randomUUID().slice(0, 6)}`, rol: 'EMPACADOR', tipoPago: 'COMISION', comPacaAgua: 110, comPacaHielo: 90, comBotellon: 0 } })
    expect((await producir(s.id, 'NOCHE', { formaPago: 'SELLADOR', participantes: [{ trabajadorId: ana.id, empaco: true, entubo: false, montoPorPaca: 80, extraPorPaca: 0 }] })).status).toBe(201)
    const j = await (await leerEquipos(new NextRequest(`http://localhost/api/produccion/equipos?selladorId=${s.id}&fecha=${HOY}`))).json()
    expect(j.sugerenciasReparto[ana.id]).toMatchObject({ montoPorPaca: 80, fuente: 'TURNO' })
    expect(j.sugerenciasReparto[nuevo.id]).toMatchObject({ montoPorPaca: 110, montoPorPacaHielo: 90, fuente: 'TARIFA' })
    // QA #1275: lo que sugiere «la oficina paga» sigue saliendo solo de turnos en que pagó la oficina, como en main.
    expect(j.ultimosMontos[ana.id]).toBeUndefined()
    expect(j.ultimosMontos[nuevo.id]).toBeUndefined()
  })
})
