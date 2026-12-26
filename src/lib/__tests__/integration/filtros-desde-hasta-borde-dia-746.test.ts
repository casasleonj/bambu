// @tests #746 / #630 F1-c — los listados con filtro desde/hasta usan el día Bogotá semiabierto
// [00:00 de desde, 00:00 del día siguiente a hasta). Una fila guardada en el último instante del día (con
// microsegundos, como los guarda PostgreSQL) pertenece a ese día; una de las 00:00:00 del día siguiente, no.
// Handlers y PostgreSQL reales; datos sintéticos.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
// La página de Embarques solo entrega datos a su cliente; el componente no hace falta en el servidor.
vi.mock('@/app/(app)/embarques/embarques-client', () => ({ default: () => null }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser, createTestCliente, numeroUnico } from './setup'
import { GET as listarGastos } from '@/app/api/gastos/route'
import { GET as listarCompras } from '@/app/api/compras/route'
import { GET as listarEmbarques } from '@/app/api/embarques/route'
import { GET as statsEmbarques } from '@/app/api/embarques/stats/route'
import { GET as listarAbonos } from '@/app/api/cartera/abonos/route'
import { GET as listarFacturas } from '@/app/api/facturas/route'
import EmbarquesPage from '@/app/(app)/embarques/page'
import { todayInBogota } from '@/lib/date-helpers'

const D = '2026-11-20'
const D1 = '2026-11-21'
const ULTIMO = `${D} 23:59:59.999500-05`
const MEDIANOCHE = `${D1} 00:00:00-05`

async function fijarFecha(tabla: string, id: string, instanteSql: string) {
  await testPrisma.$executeRawUnsafe(`UPDATE "${tabla}" SET fecha = $1::timestamptz WHERE id = $2`, instanteSql, id)
}

type Cuerpo = Record<string, unknown>
async function pedir(handler: (r: NextRequest) => Promise<Response>, ruta: string): Promise<Cuerpo> {
  const res = await handler(new NextRequest(`http://localhost${ruta}`))
  expect(res.status).toBe(200)
  return (await res.json()) as Cuerpo
}
function idsDe(lista: unknown): string[] {
  return (Array.isArray(lista) ? lista : []).map((x) => (x as { id: string }).id)
}

describe('#746 — borde del día en los listados con desde/hasta', () => {
  const ids: Record<string, { ultimo: string; medianoche: string }> = {}
  let trabajadorId: string
  let hoyUltimo: string

  beforeAll(async () => {
    await resetAndSeed()
    const admin = await getAdminUser()
    mockAuth.mockResolvedValue({
      user: { id: admin.id, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
    const sufijo = randomUUID().slice(0, 8)

    // Gastos
    const g1 = await testPrisma.gasto.create({ data: { categoria: 'OTROS', descripcion: `g746-u-${sufijo}`, monto: 1000 } })
    const g2 = await testPrisma.gasto.create({ data: { categoria: 'OTROS', descripcion: `g746-m-${sufijo}`, monto: 2000 } })
    await fijarFecha('Gasto', g1.id, ULTIMO); await fijarFecha('Gasto', g2.id, MEDIANOCHE)
    ids.gasto = { ultimo: g1.id, medianoche: g2.id }

    // Compras de insumos
    const proveedor = await testPrisma.proveedor.create({ data: { nombre: `Prov 746 ${sufijo}` } })
    const insumo = await testPrisma.insumo.create({ data: { nombre: `Insumo 746 ${sufijo}`, unidad: 'UND' } })
    const c1 = await testPrisma.compraInsumo.create({ data: { numero: `C746U-${sufijo}`, proveedorId: proveedor.id, insumoId: insumo.id, cantidad: 1, montoTotal: 1000 } })
    const c2 = await testPrisma.compraInsumo.create({ data: { numero: `C746M-${sufijo}`, proveedorId: proveedor.id, insumoId: insumo.id, cantidad: 1, montoTotal: 2000 } })
    await fijarFecha('CompraInsumo', c1.id, ULTIMO); await fijarFecha('CompraInsumo', c2.id, MEDIANOCHE)
    ids.compra = { ultimo: c1.id, medianoche: c2.id }

    // Embarques
    const t = await testPrisma.trabajador.create({ data: { nombre: `Rep 746 ${sufijo}`, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION' } })
    trabajadorId = t.id
    const e1 = await testPrisma.embarque.create({ data: { trabajadorId, estado: 'CERRADO', baseDinero: 0, pacasAgua: 4 } })
    const e2 = await testPrisma.embarque.create({ data: { trabajadorId, estado: 'CERRADO', baseDinero: 0, pacasAgua: 3 } })
    await fijarFecha('Embarque', e1.id, ULTIMO); await fijarFecha('Embarque', e2.id, MEDIANOCHE)
    ids.embarque = { ultimo: e1.id, medianoche: e2.id }
    const e3 = await testPrisma.embarque.create({ data: { trabajadorId, estado: 'CERRADO', baseDinero: 0, pacasAgua: 2 } })
    await fijarFecha('Embarque', e3.id, `${todayInBogota()} 23:59:59.999500-05`)
    hoyUltimo = e3.id

    // Facturas y abonos
    const cliente = await createTestCliente(`f746-${sufijo}`)
    const facturaEn = async (instante: string) => {
      const pedido = await testPrisma.pedido.create({ data: {
        clienteId: cliente.id, canal: 'PUNTO', total: 5000, totalPagado: 0, saldo: 5000,
        estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', estadoPago: 'PENDIENTE',
      } })
      const f = await testPrisma.factura.create({ data: {
        numero: numeroUnico('FAC'), clienteId: cliente.id, pedidoId: pedido.id, subtotal: 5000, total: 5000, saldo: 5000,
      } })
      await fijarFecha('Factura', f.id, instante)
      return f
    }
    const f1 = await facturaEn(ULTIMO)
    const f2 = await facturaEn(MEDIANOCHE)
    ids.factura = { ultimo: f1.id, medianoche: f2.id }
    const abonoEn = async (facturaId: string, instante: string) => {
      const a = await testPrisma.abono.create({ data: {
        numero: numeroUnico('ABO'), facturaId, clienteId: cliente.id, monto: 1000, metodoPago: 'EFECTIVO',
      } })
      await fijarFecha('Abono', a.id, instante)
      return a
    }
    ids.abono = { ultimo: (await abonoEn(f1.id, ULTIMO)).id, medianoche: (await abonoEn(f2.id, MEDIANOCHE)).id }
  })
  afterAll(disconnect)

  const casos: Array<[string, (r: NextRequest) => Promise<Response>, string, string]> = [
    ['gastos', listarGastos, '/api/gastos', 'gastos'],
    ['compras', listarCompras, '/api/compras', 'compras'],
    ['embarques', listarEmbarques, '/api/embarques', 'embarques'],
    ['abonos', listarAbonos, '/api/cartera/abonos', 'data'],
    ['facturas', listarFacturas, '/api/facturas', 'facturas'],
  ]
  const claveIds: Record<string, string> = { gastos: 'gasto', compras: 'compra', embarques: 'embarque', abonos: 'abono', facturas: 'factura' }

  for (const [nombre, handler, ruta, lista] of casos) {
    it(`${nombre}: desde=hasta=D cuenta la fila de las 23:59:59.999500 y no la de las 00:00 del día siguiente`, async () => {
      const extra = nombre === 'abonos' ? '&incluirCobrosDelDia=true' : ''
      const body = await pedir(handler, `${ruta}?desde=${D}&hasta=${D}&pageSize=100${extra}`)
      const got = idsDe(body.data ?? body[lista])
      const esperado = ids[claveIds[nombre]]
      expect(got).toContain(esperado.ultimo)
      expect(got).not.toContain(esperado.medianoche)
    })
    it(`${nombre}: desde=hasta=D+1 cuenta la de las 00:00 y no la del último instante anterior`, async () => {
      const extra = nombre === 'abonos' ? '&incluirCobrosDelDia=true' : ''
      const body = await pedir(handler, `${ruta}?desde=${D1}&hasta=${D1}&pageSize=100${extra}`)
      const got = idsDe(body.data ?? body[lista])
      const esperado = ids[claveIds[nombre]]
      expect(got).toContain(esperado.medianoche)
      expect(got).not.toContain(esperado.ultimo)
    })
  }

  it('gastos: ?fecha=D también cuenta el último instante', async () => {
    const body = await pedir(listarGastos, `/api/gastos?fecha=${D}&pageSize=100`)
    expect(idsDe(body.data)).toContain(ids.gasto.ultimo)
    expect(idsDe(body.data)).not.toContain(ids.gasto.medianoche)
  })

  it('embarques sin fechas (hoy): cuenta el embarque del último instante de hoy', async () => {
    const body = await pedir(listarEmbarques, `/api/embarques?pageSize=100`)
    expect(idsDe(body.embarques)).toContain(hoyUltimo)
  })

  it('página de Embarques (primera carga, hoy): incluye el embarque del último instante de hoy, como la API', async () => {
    const el = (await EmbarquesPage()) as { props: { initialData: { embarques: Array<{ id: string }> } } } | null
    expect(el).not.toBeNull()
    expect(el!.props.initialData.embarques.map((e) => e.id)).toContain(hoyUltimo)
  })

  it('estadísticas de embarques: D cuenta el embarque del último instante y no el de las 00:00', async () => {
    const body = await pedir(statsEmbarques, `/api/embarques/stats?desde=${D}&hasta=${D}&trabajadorId=${trabajadorId}`)
    expect(JSON.stringify(body)).toContain(ids.embarque.ultimo)
    expect(JSON.stringify(body)).not.toContain(ids.embarque.medianoche)
  })
})
