// @tests #746 / #630 F1-b — el Reporte de Ventas usa el día Bogotá semiabierto [00:00, 00:00 del siguiente).
// Un pedido creado en el último instante del día (con microsegundos, como los guarda PostgreSQL) pertenece a ese
// día; uno de las 00:00:00 del día siguiente, no. Handler y PostgreSQL reales; datos sintéticos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser, createTestCliente } from './setup'
import { GET as reporteVentas } from '@/app/api/reportes/ventas/route'

const D = '2026-11-20'
const D1 = '2026-11-21'

/** Pedido entregado con `fecha` fijada en SQL, para conservar microsegundos que un Date de JS no tiene. */
async function pedidoEn(instanteSql: string, clienteId: string, total: number, pagado: number) {
  const p = await testPrisma.pedido.create({ data: {
    clienteId, canal: 'PUNTO', total, totalPagado: pagado, saldo: total - pagado,
    estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', estadoPago: pagado >= total ? 'PAGADO' : 'PENDIENTE',
    cPacaAguaPed: 1,
  } })
  await testPrisma.$executeRawUnsafe(`UPDATE "Pedido" SET fecha = $1::timestamptz WHERE id = $2`, instanteSql, p.id)
  return p
}

async function pedir(query: string) {
  const res = await reporteVentas(new NextRequest(`http://localhost/api/reportes/ventas?${query}&all=true`))
  expect(res.status).toBe(200)
  const body = await res.json()
  return (body.data ?? body) as { total: number; pedidos: Array<{ id: string }>; resumen: { totalVentas: number; totalPagado: number; totalFiado: number } }
}

describe('#746 — borde del día en el Reporte de Ventas', () => {
  let clienteId: string
  let ultimoInstante: string
  let medianoche: string
  let mediodia: string

  beforeAll(async () => {
    await resetAndSeed()
    const adminId = (await getAdminUser()).id
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
    clienteId = (await createTestCliente(`rv746-${Date.now()}`)).id
  })
  afterAll(disconnect)

  beforeEach(async () => {
    await testPrisma.pago.deleteMany({ where: { pedido: { clienteId } } })
    await testPrisma.pedido.deleteMany({ where: { clienteId } })
    ultimoInstante = (await pedidoEn(`${D} 23:59:59.999500-05`, clienteId, 7000, 7000)).id
    medianoche = (await pedidoEn(`${D1} 00:00:00-05`, clienteId, 5000, 5000)).id
    mediodia = (await pedidoEn(`${D} 12:00:00-05`, clienteId, 3000, 0)).id
  })

  it('un día: cuenta el pedido de las 23:59:59.999500 y no el de las 00:00 del día siguiente', async () => {
    const r = await pedir(`start=${D}&end=${D}`)
    const ids = r.pedidos.map(p => p.id)
    expect(ids).toContain(ultimoInstante)
    expect(ids).toContain(mediodia)
    expect(ids).not.toContain(medianoche)
    expect(r.resumen.totalVentas).toBe(10000) // 7.000 + 3.000; no 3.000 ni 15.000
    expect(r.resumen.totalPagado).toBe(7000)
    expect(r.resumen.totalFiado).toBe(3000)
  })

  it('el día siguiente: cuenta el de las 00:00 y no el del último instante anterior', async () => {
    const r = await pedir(`start=${D1}&end=${D1}`)
    const ids = r.pedidos.map(p => p.id)
    expect(ids).toEqual([medianoche])
    expect(r.resumen.totalVentas).toBe(5000)
  })

  it('rango de dos días: cuenta los tres una sola vez', async () => {
    const r = await pedir(`start=${D}&end=${D1}`)
    expect(r.pedidos.map(p => p.id).sort()).toEqual([ultimoInstante, medianoche, mediodia].sort())
    expect(r.resumen.totalVentas).toBe(15000)
  })

  it('fin con hora explícita (ISO) se respeta tal cual, sin redondear al día', async () => {
    // 17:00Z = 12:00 Bogotá; el esquema solo acepta ISO en UTC (Z).
    const r = await pedir(`start=${D}&end=${encodeURIComponent(`${D}T17:00:00.000Z`)}`)
    expect(r.pedidos.map(p => p.id)).toEqual([mediodia])
  })
})
