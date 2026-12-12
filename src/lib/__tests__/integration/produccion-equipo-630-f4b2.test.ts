// @tests #630 F4B-2 — equipo de producción: el sellador registra quién lo acompañó; en «la oficina paga» cada acompañante
// cobra su parte (monto por paca + extra si hizo las dos tareas) y al sellador le queda el resto del total del equipo
// (su tarifa de pacas × pacas). La suma nunca pasa del total; los botellones no se reparten; corregir el equipo después de
// un pago se bloquea. Handlers y PostgreSQL reales; datos sintéticos.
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
import { PUT as corregirProduccion } from '@/app/api/produccion/[id]/route'
import { GET as leerEquipos, PUT as guardarEquipo } from '@/app/api/produccion/equipos/route'
import { POST as pagarComision } from '@/app/api/nomina/dia/pagar/route'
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

describe('#630 F4B-2 — equipo de producción', () => {
  beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id })
  beforeEach(() => mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' }))
  afterAll(disconnect)

  it('«la oficina paga»: cada acompañante cobra su parte, el sellador lo que queda y los botellones siguen siendo suyos', async () => {
    const pedro = await persona('SELLADOR', 'Pedro')
    const ana = await persona('EMPACADOR', 'Ana')
    const luis = await persona('EMPACADOR', 'Luis')
    const res = await producir(pedro.id, 'MANANA', { formaPago: 'OFICINA', participantes: [
      { trabajadorId: ana.id, empaco: true, entubo: true, montoPorPaca: 100, extraPorPaca: 50 },
      { trabajadorId: luis.id, empaco: true, entubo: false, montoPorPaca: 130 },
    ] })
    expect(res.status).toBe(201)
    const p = await testPrisma.produccion.findFirstOrThrow({ where: { trabajadorId: pedro.id }, include: { participantes: true } })
    expect(p.formaPago).toBe('OFICINA')
    expect(Number(p.comSellTotal)).toBe(300 * 500 + 100 * 400 + 10 * 330) // 193.300: el registro del sellador no cambia
    const parte = (id: string) => Number(p.participantes.find((x) => x.trabajadorId === id)?.comision)
    expect(parte(ana.id)).toBe(60_000) // (100 + 50) × 400
    expect(parte(luis.id)).toBe(52_000) // 130 × 400

    expect(await filaCierre(ana.id)).toMatchObject({ total: 60_000, pendiente: 60_000, equipo: { papel: 'AYUDANTE', oficinaPaga: true } })
    expect(await filaCierre(luis.id)).toMatchObject({ total: 52_000 })
    // 190.000 de pacas − 112.000 de los acompañantes + 3.300 de botellones
    expect(await filaCierre(pedro.id)).toMatchObject({ total: 81_300, equipo: { papel: 'SELLADOR', oficinaPaga: true } })

    // Se le paga a Ana con el mismo botón de hoy; luego cambiar el equipo de ese turno queda bloqueado.
    const pago = await pagarComision(pedir('POST', '/api/nomina/dia/pagar', { fechaPagoReal: HOY, trabajadorId: ana.id, fecha: HOY, offlineId: `pc-${randomUUID()}`, montoEsperado: 60_000, concepto: 'PRODUCCION' }))
    expect(pago.status).toBe(201)
    expect(await filaCierre(ana.id)).toMatchObject({ pagado: 60_000, pendiente: 0 })
    const correccion = await corregirProduccion(pedir('PUT', `/api/produccion/${p.id}`, {
      equipo: { formaPago: 'OFICINA', participantes: [{ trabajadorId: ana.id, empaco: true, entubo: false, montoPorPaca: 90 }] },
      obs: 'Prueba sintética',
    }), { params: Promise.resolve({ id: p.id }) })
    expect(correccion.status).toBe(409)
    expect((await correccion.json()).error.code).toBe('PAGO_YA_REGISTRADO')
  })

  it('si las partes pasan del total del equipo no se guarda nada', async () => {
    const s = await persona('SELLADOR', 'Carlos')
    const a = await persona('EMPACADOR', 'Marta')
    const res = await producir(s.id, 'TARDE', { formaPago: 'OFICINA', participantes: [{ trabajadorId: a.id, empaco: true, entubo: false, montoPorPaca: 600 }] })
    expect(res.status).toBe(422)
    expect((await res.json()).error.code).toBe('REPARTO_SUPERA_TOTAL')
    expect(await testPrisma.produccion.count({ where: { trabajadorId: s.id } })).toBe(0)
  })

  it('«el sellador reparte»: los acompañantes quedan anotados y el sellador cobra todo', async () => {
    const s = await persona('SELLADOR', 'Raúl')
    const a = await persona('ENTUBADOR', 'Sofía')
    expect((await producir(s.id, 'NOCHE', { formaPago: 'SELLADOR', participantes: [{ trabajadorId: a.id, empaco: false, entubo: true, montoPorPaca: 0 }] })).status).toBe(201)
    expect(await filaCierre(s.id)).toMatchObject({ total: 193_300, equipo: { papel: 'SELLADOR', oficinaPaga: false } })
    expect(await filaCierre(a.id)).toBeUndefined()
  })

  it('el sellador no puede ir de acompañante de sí mismo', async () => {
    const s = await persona('SELLADOR', 'Iván')
    const res = await producir(s.id, 'JORNADA', { formaPago: 'OFICINA', participantes: [{ trabajadorId: s.id, empaco: true, entubo: false, montoPorPaca: 10 }] })
    expect(res.status).toBe(422)
    expect((await res.json()).error.code).toBe('EQUIPO_AYUDANTE_ES_SELLADOR')
  })

  it('Equipos: la oficina arma el equipo sin montos y al registrar salen sus miembros y lo del último turno', async () => {
    const s = await persona('SELLADOR', 'Tomás')
    const a = await persona('EMPACADOR', 'Lina')
    const g = await guardarEquipo(pedir('PUT', '/api/produccion/equipos', { selladorId: s.id, formaPago: 'OFICINA', miembros: [{ trabajadorId: a.id, empaco: true, entubo: false }] }))
    expect(g.status).toBe(200)
    expect((await producir(s.id, 'MANANA', { formaPago: 'OFICINA', participantes: [{ trabajadorId: a.id, empaco: true, entubo: false, montoPorPaca: 120 }] })).status).toBe(201)
    const r = await leerEquipos(pedir('GET', `/api/produccion/equipos?selladorId=${s.id}&fecha=${HOY}`))
    const j = await r.json()
    expect(j.equipos[0]).toMatchObject({ selladorId: s.id, formaPago: 'OFICINA', miembros: [{ trabajadorId: a.id, empaco: true }] })
    expect(j.ultimosMontos[a.id]).toMatchObject({ montoPorPaca: 120 })
    expect(j.tarifa).toEqual({ comPacaAgua: 500, comPacaHielo: 400 })
  })
})
