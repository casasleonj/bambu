// @tests #1029 HU-03-B — corregir el inventario al revisar un caso: entra en el primer día sin cerrar, el caso se revisa
// una vez, una corrección es otra línea y nada se borra. Handlers y PostgreSQL reales; datos sintéticos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { todayInBogota, dateRangeForDay, dayInBogota } from '@/lib/date-helpers'

const actor = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async (roles: string[]) => (roles.includes(actor.role) ? { user: actor } : new Response(null, { status: 403 }))),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

import { GET as listar, POST as ajustar } from '@/app/api/inventario/ajustes/route'
import { abrirCasosInventario } from '@/lib/casos-inventario'
import { resolverStockInicial } from '@/lib/stock-inicial'

const HOY = todayInBogota()
const AYER = dayInBogota(new Date(dateRangeForDay(HOY).gte.getTime() - 1))
const MANANA = dayInBogota(dateRangeForDay(HOY).lt)
const post = (body: unknown) => new NextRequest('http://localhost/api/inventario/ajustes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

async function cerrarDia(dia: string) {
  await testPrisma.cierreDia.create({ data: {
    fecha: dateRangeForDay(dia).gte, numPedidos: 0, totalVentas: 0, cobrado: 0, fiado: 0, efectivo: 0, transferencia: 0, nequi: 0, daviplata: 0, bono: 0,
    baseDia: 0, comisiones: 0, salarios: 0, gastos: 0, netoCaja: 0, stockIniAgua: 0, prodAgua: 0, stockFinAgua: 88, stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
  } })
}
async function caso(dia: string, producto: 'PACA_AGUA' | 'BOTELLON' = 'PACA_AGUA') {
  const [c] = await abrirCasosInventario(testPrisma, {
    fecha: dia, marcados: [{ producto, diferencia: -2, negativoPor: 0 }], inventario: {}, justificacion: 'Faltan dos',
  })
  return c.casoId
}

describe('#1029 HU-03-B — ajustes de inventario al revisar', () => {
  beforeAll(async () => { await resetAndSeed(); actor.id = (await getAdminUser()).id })
  beforeEach(async () => {
    actor.role = 'ADMIN'
    await testPrisma.ajusteInventario.deleteMany({})
    await testPrisma.responsibilityCase.deleteMany({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })
    await testPrisma.cierreDia.deleteMany({})
  })
  afterAll(disconnect)

  it('caso de ayer, hoy sin cerrar: el ajuste entra hoy, el caso queda revisado y el cierre de ayer no cambia', async () => {
    await cerrarDia(AYER)
    const id = await caso(AYER)
    const r = await ajustar(post({ casoId: id, cantidad: 2, motivo: 'Estaban detrás del cuarto frío' }))
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    const a = await testPrisma.ajusteInventario.findFirstOrThrow()
    expect(dayInBogota(a.dia)).toBe(HOY)
    expect(a).toMatchObject({ producto: 'PACA_AGUA', cantidad: 2, corrigeAId: null })
    expect((await testPrisma.responsibilityCase.findUniqueOrThrow({ where: { id } })).estado).toBe('RESUELTA_SIN_CARGO')
    expect((await testPrisma.cierreDia.findFirstOrThrow()).stockFinAgua).toBe(88)
  })

  it('un caso de botellones también se ajusta (la restricción de la tabla acepta BOTELLON)', async () => {
    await cerrarDia(AYER)
    const id = await caso(AYER, 'BOTELLON')
    const r = await ajustar(post({ casoId: id, cantidad: 1, motivo: 'Un botellón estaba en la bodega' }))
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    expect(await testPrisma.ajusteInventario.findFirstOrThrow()).toMatchObject({ producto: 'BOTELLON', cantidad: 1 })
  })

  it('revisado justo después de cerrar hoy: el ajuste entra mañana', async () => {
    await cerrarDia(HOY)
    const id = await caso(HOY)
    const r = await ajustar(post({ casoId: id, cantidad: -1, motivo: 'Una de más' }))
    expect(r.status).toBe(201)
    expect(dayInBogota((await testPrisma.ajusteInventario.findFirstOrThrow()).dia)).toBe(MANANA)
  })

  it('un caso se revisa una sola vez', async () => {
    await cerrarDia(AYER)
    const id = await caso(AYER)
    expect((await ajustar(post({ casoId: id, cantidad: 2, motivo: 'a' }))).status).toBe(201)
    const otra = await ajustar(post({ casoId: id, cantidad: 3, motivo: 'b' }))
    expect(otra.status).toBe(409)
    expect((await otra.json()).error.code).toBe('CASO_YA_REVISADO')
    expect(await testPrisma.ajusteInventario.count()).toBe(1)
  })

  it('un administrador corrige con una línea nueva; la anterior sigue; el total del caso es la suma', async () => {
    await cerrarDia(AYER)
    const id = await caso(AYER)
    const primero = (await (await ajustar(post({ casoId: id, cantidad: 2, motivo: 'a' }))).json()).ajuste.id as string
    const r = await ajustar(post({ casoId: id, cantidad: 3, motivo: 'Eran 5, no 2', corrigeAId: primero }))
    expect(r.status).toBe(201)
    const lista = await (await listar(new NextRequest(`http://localhost/api/inventario/ajustes?casoId=${id}`))).json()
    expect(lista.ajustes).toHaveLength(2)
    expect(lista.total).toBe(5)
  })

  it('un asistente no corrige un ajuste ya hecho', async () => {
    await cerrarDia(AYER)
    const id = await caso(AYER)
    const primero = (await (await ajustar(post({ casoId: id, cantidad: 2, motivo: 'a' }))).json()).ajuste.id as string
    actor.role = 'ASISTENTE'
    expect((await ajustar(post({ casoId: id, cantidad: 3, motivo: 'b', corrigeAId: primero }))).status).toBe(403)
  })

  it('cantidad 0 o sin motivo: 400', async () => {
    const id = await caso(AYER)
    expect((await ajustar(post({ casoId: id, cantidad: 0, motivo: 'a' }))).status).toBe(400)
    expect((await ajustar(post({ casoId: id, cantidad: 2, motivo: '  ' }))).status).toBe(400)
  })

  it('un día sin cierre que recibió un ajuste lo arrastra al inicial teórico del día siguiente', async () => {
    const anteayer = dayInBogota(new Date(dateRangeForDay(AYER).gte.getTime() - 1))
    await cerrarDia(anteayer)
    const id = await caso(anteayer) // ayer sin cerrar: el ajuste cae ayer
    await ajustar(post({ casoId: id, cantidad: 2, motivo: 'a' }))
    expect(dayInBogota((await testPrisma.ajusteInventario.findFirstOrThrow()).dia)).toBe(AYER)
    expect((await resolverStockInicial(testPrisma, dateRangeForDay(HOY).gte)).stockIniAgua).toBe(90)
  })
})
