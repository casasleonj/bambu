// @tests #630 F4A — conteo único de unidades buenas y stock final físico opcional. Handlers y PostgreSQL reales; datos sintéticos.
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

let adminId: string
const json = { 'Content-Type': 'application/json' }
const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', { method: 'POST', headers: json, body: JSON.stringify(body) })
const put = (id: string, body: unknown) => new NextRequest(`http://localhost/api/produccion/${id}`, { method: 'PUT', headers: json, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

const sellador = () => testPrisma.trabajador.create({
  data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
})
const itemsDe = (id: string) => testPrisma.produccionItem.findMany({
  where: { produccionId: id }, orderBy: { producto: 'asc' },
})
const agua = async (id: string) => (await itemsDe(id)).find(i => i.producto === 'PACA_AGUA')!

async function limpiar() {
  await testPrisma.produccionItem.deleteMany({})
  await testPrisma.produccion.deleteMany({})
  await testPrisma.cierreDia.deleteMany({})
  await testPrisma.config.deleteMany({ where: { clave: { in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO', 'STOCK_INI_BOTELLON', 'STOCK_ESTIMADO_HOY'] } } })
}

describe('#630 F4A — conteo único y stock final físico opcional', () => {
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

  const alta = async (items: unknown[], extra: Record<string, unknown> = {}) => {
    const s = await sellador()
    const res = await crearProduccion(post({ turno: 'MANANA', trabajadorId: s.id, items, ...extra }))
    return { res, s }
  }

  it('A · un solo conteo `producido`: queda en producido y en conteoA/conteoB, sin físico = NULL y sin diferencia', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }])
    expect(res.status).toBe(201)
    const id = (await res.json()).produccion.id as string
    const a = await agua(id)
    expect([a.producido, a.conteoA, a.conteoB]).toEqual([25, 25, 25])
    expect(a.stockFinFisico).toBeNull()
    expect(a.diferencia).toBe(0)
  })

  it('B · sin físico no se exige observación (no hay diferencia que justificar)', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }])
    expect(res.status).toBe(201) // sin obs
  })

  it('C · un 0 contado expresamente SÍ es un conteo: diferencia y observación requerida', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25, stockFinFisico: 0 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }])
    expect(res.status).toBe(400) // observación requerida: esperado 25, contado 0
    expect(JSON.stringify(await res.json())).toMatch(/observaciones/)
  })

  it('D · con observación y un 0 contado se guarda la diferencia real', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25, stockFinFisico: 0 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }], { obs: 'Se llevaron el stock' })
    expect(res.status).toBe(201)
    const a = await agua((await res.json()).produccion.id)
    expect([a.stockFinFisico, a.diferencia]).toEqual([0, 25])
  })

  it('E · un cliente anterior con conteoA/conteoB sigue funcionando', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', conteoA: 30, conteoB: 30, stockFinFisico: 30 }, { producto: 'PACA_HIELO', conteoA: 0, conteoB: 0, stockFinFisico: 0 }])
    expect(res.status).toBe(201)
    expect((await agua((await res.json()).produccion.id)).producido).toBe(30)
  })

  it('F · PUT con `producido` corrige el conteo y recalcula', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }])
    const id = (await res.json()).produccion.id as string
    const r2 = await editarProduccion(put(id, { items: [{ producto: 'PACA_AGUA', producido: 40 }, { producto: 'PACA_HIELO' }] }), ctx(id))
    expect(r2.status).toBe(200)
    const a = await agua(id)
    expect([a.producido, a.conteoA, a.conteoB, a.stockFinEsperado]).toEqual([40, 40, 40, 40])
  })

  it('G · PUT con stockFinFisico null devuelve el registro a «sin dato»', async () => {
    const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25, stockFinFisico: 25 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }])
    const id = (await res.json()).produccion.id as string
    expect((await agua(id)).stockFinFisico).toBe(25)
    const r2 = await editarProduccion(put(id, { items: [{ producto: 'PACA_AGUA', stockFinFisico: null }, { producto: 'PACA_HIELO' }] }), ctx(id))
    expect(r2.status).toBe(200)
    const a = await agua(id)
    expect([a.stockFinFisico, a.diferencia]).toEqual([null, 0])
  })

  it('H · reintento con el mismo offlineId (sin físico) es idempotente: no duplica', async () => {
    const s = await sellador()
    const cuerpo = { turno: 'MANANA', trabajadorId: s.id, offlineId: randomUUID(), items: [{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }] }
    const r1 = await crearProduccion(post(cuerpo))
    const r2 = await crearProduccion(post(cuerpo))
    expect(r1.status).toBe(201)
    expect(r2.status).toBe(200)
    expect(await testPrisma.produccion.count({ where: { trabajadorId: s.id } })).toBe(1)
  })

  describe('edición concurrente (precondición `expectedUpdatedAt`)', () => {
    const crear = async () => {
      const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25 }, { producto: 'PACA_HIELO', producido: 0 }])
      const p = (await res.json()).produccion as { id: string; updatedAt: string }
      return p
    }
    const cambiarObs = (id: string, obs: string, expectedUpdatedAt?: string) =>
      editarProduccion(put(id, { obs, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) }), ctx(id))

    it('I · con la versión vigente guarda y devuelve una versión nueva', async () => {
      const p = await crear()
      const r = await cambiarObs(p.id, 'primera', p.updatedAt)
      expect(r.status).toBe(200)
      const nueva = (await r.json()).produccion.updatedAt as string
      expect(nueva).not.toBe(p.updatedAt)
    })

    it('J · dos pantallas con la misma versión: la segunda NO pisa en silencio (409 con el estado actual)', async () => {
      const p = await crear()
      const a = await cambiarObs(p.id, 'de la pantalla A', p.updatedAt)
      expect(a.status).toBe(200)
      const b = await cambiarObs(p.id, 'de la pantalla B', p.updatedAt)
      expect(b.status).toBe(409)
      const cuerpo = await b.json()
      expect(cuerpo.error?.code).toBe('PRODUCCION_CONCURRENTE')
      expect(cuerpo.error?.impacto?.actualizadoEn).toBeTruthy()
      // La pantalla muestra lo que dice ahora el registro: 25 pacas de agua.
      expect(cuerpo.error?.impacto?.producidoAgua).toBe(25)
      const guardado = await testPrisma.produccion.findUnique({ where: { id: p.id }, select: { obs: true } })
      expect(guardado?.obs).toBe('de la pantalla A')
    })

    it('K · sin `expectedUpdatedAt` (cliente anterior) se comporta como hasta hoy', async () => {
      const p = await crear()
      expect((await cambiarObs(p.id, 'uno')).status).toBe(200)
      expect((await cambiarObs(p.id, 'dos')).status).toBe(200)
    })

    it('L · fecha de versión inválida se rechaza', async () => {
      const p = await crear()
      expect((await cambiarObs(p.id, 'x', 'no-es-fecha')).status).toBe(400)
    })
  })

  describe('historial filtrable (GET)', () => {
    const listar = async (qs: string) => {
      const r = await listarProduccion(new NextRequest(`http://localhost/api/produccion${qs}`))
      return { status: r.status, body: await r.json() }
    }
    it('M · filtra por sellador y turno; sin filtros devuelve lo de hoy como siempre', async () => {
      const { s } = await alta([{ producto: 'PACA_AGUA', producido: 10 }, { producto: 'PACA_HIELO', producido: 0 }])
      await alta([{ producto: 'PACA_AGUA', producido: 20 }, { producto: 'PACA_HIELO', producido: 0 }])
      const todo = await listar('')
      expect(todo.body.produccion).toHaveLength(2)
      const uno = await listar(`?trabajadorId=${s.id}`)
      expect(uno.body.produccion).toHaveLength(1)
      expect(uno.body.produccion[0].trabajadorId).toBe(s.id)
      expect((await listar('?turno=TARDE')).body.produccion).toHaveLength(0)
      expect((await listar('?turno=MANANA')).body.produccion).toHaveLength(2)
    })
    it('M2 · informa los días cerrados del rango (solo lectura en el historial)', async () => {
      await alta([{ producto: 'PACA_AGUA', producido: 10 }, { producto: 'PACA_HIELO', producido: 0 }])
      const hoy = (await listar('')).body.produccion[0].fecha.slice(0, 10)
      expect((await listar('')).body.diasCerrados).toEqual([])
      await testPrisma.cierreDia.create({ data: { fecha: new Date(`${hoy}T05:00:00.000Z`), cerradoPor: adminId, stockFinAgua: 0, stockFinHielo: 0 } })
      expect((await listar('')).body.diasCerrados).toEqual([hoy])
    })
    it('N · parámetros inválidos responden 400', async () => {
      expect((await listar('?desde=2026-13-45')).status).toBe(400)
      expect((await listar('?turno=MADRUGADA')).status).toBe(400)
    })
  })

  describe('alcance del conteo final', () => {
    it('O · se guarda con el registro y se puede cambiar o borrar', async () => {
      const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25, stockFinFisico: 25 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }], { conteoFinalAlcance: 'TURNO' })
      expect(res.status).toBe(201)
      const id = (await res.json()).produccion.id as string
      const leer = async () => (await testPrisma.produccion.findUnique({ where: { id }, select: { conteoFinalAlcance: true } }))?.conteoFinalAlcance
      expect(await leer()).toBe('TURNO')
      expect((await editarProduccion(put(id, { conteoFinalAlcance: 'DIA' }), ctx(id))).status).toBe(200)
      expect(await leer()).toBe('DIA')
      expect((await editarProduccion(put(id, { conteoFinalAlcance: null }), ctx(id))).status).toBe(200)
      expect(await leer()).toBeNull()
    })
    it('P · sin alcance (cliente anterior) queda NULL, no se inventa', async () => {
      const { res } = await alta([{ producto: 'PACA_AGUA', producido: 25, stockFinFisico: 25 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }])
      const id = (await res.json()).produccion.id as string
      expect((await testPrisma.produccion.findUnique({ where: { id }, select: { conteoFinalAlcance: true } }))?.conteoFinalAlcance).toBeNull()
    })
    it('Q · el reintento con otro alcance NO se toma por el mismo envío (huella)', async () => {
      const s = await sellador()
      const base = { turno: 'MANANA', trabajadorId: s.id, offlineId: randomUUID(), items: [{ producto: 'PACA_AGUA', producido: 5, stockFinFisico: 5 }, { producto: 'PACA_HIELO', producido: 0, stockFinFisico: 0 }] }
      expect((await crearProduccion(post({ ...base, conteoFinalAlcance: 'TURNO' }))).status).toBe(201)
      expect((await crearProduccion(post({ ...base, conteoFinalAlcance: 'TURNO' }))).status).toBe(200)
      expect((await crearProduccion(post({ ...base, conteoFinalAlcance: 'DIA' }))).status).toBeGreaterThanOrEqual(400)
    })
  })
})
