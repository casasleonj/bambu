// @tests #1060 F5 (#1058, #1059) — pruebas transversales de precio por tramo y canal.
// PostgreSQL real y rutas reales: la misma cantidad y canal dan el mismo precio en la vista previa, al crear,
// al editar y al repetir el envío (offline); un cambio de tarifa no reprecia lo ya guardado; y la comisión
// depende de las unidades, no del precio. Datos 100% sintéticos.
import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { POST as crear } from '@/app/api/pedidos/route'
import { PUT as editar } from '@/app/api/pedidos/[id]/route'
import { POST as vistaPrevia } from '@/app/api/pedidos/preview/route'
import { comisionDiaConEstado } from '@/lib/comision-pagada'
import { startOfDayBogota } from '@/lib/dates'

type Canal = 'PUNTO' | 'DOMICILIO'
const req = (path: string, body: unknown, method = 'POST') =>
  new NextRequest(`http://localhost/api/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

interface Tramo { canal: Canal | 'AMBOS'; cantMin: number; cantMax: number | null; precio: number }
/** Matriz del Plan Maestro #1060 (D5): 1–3 Punto 2800 / Domicilio 3000; 4–9 ambos 2500; 10+ ambos 2300. */
const MATRIZ: Tramo[] = [
  { canal: 'PUNTO', cantMin: 1, cantMax: 3, precio: 2800 },
  { canal: 'DOMICILIO', cantMin: 1, cantMax: 3, precio: 3000 },
  { canal: 'AMBOS', cantMin: 4, cantMax: 9, precio: 2500 },
  { canal: 'AMBOS', cantMin: 10, cantMax: null, precio: 2300 },
]
const esperado = (canal: Canal, cant: number) => (cant <= 3 ? (canal === 'PUNTO' ? 2800 : 3000) : cant <= 9 ? 2500 : 2300)
const LIMITES = [1, 3, 4, 9, 10, 11]
const vecino = (cant: number) => (cant === 3 ? 4 : cant === 4 ? 3 : cant === 9 ? 10 : cant === 10 ? 9 : cant + 1)

describe('#1060 F5 · precio por tramo y canal, de punta a punta', () => {
  let adminId: string, clienteId: string, productoId: string

  async function cargarMatriz(m: Tramo[] = MATRIZ) {
    await db.precioVolumen.updateMany({ where: { productoId }, data: { activo: false } })
    for (const t of m) {
      await db.precioVolumen.upsert({
        where: { productoId_canal_cantMin: { productoId, canal: t.canal, cantMin: t.cantMin } },
        update: { cantMax: t.cantMax, precio: t.precio, precioMinimo: t.precio, activo: true },
        create: { productoId, canal: t.canal, cantMin: t.cantMin, cantMax: t.cantMax, precio: t.precio, precioMinimo: t.precio },
      })
    }
  }
  async function crearPedido(canal: Canal, cantidad: number, offlineId = randomUUID()) {
    auth.user.id = adminId
    auth.user.role = 'ADMIN'
    return crear(req('pedidos', { clienteId, canal, items: [{ producto: 'PACA_AGUA', cantidad }], offlineId }))
  }
  const itemDe = async (pedidoId: string) => db.pedidoItem.findFirstOrThrow({ where: { pedidoId, producto: 'PACA_AGUA' } })

  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await db.user.findUniqueOrThrow({ where: { username: 'admin' } })).id
    productoId = (await db.producto.findUniqueOrThrow({ where: { codigo: 'PACA_AGUA' } })).id
    clienteId = (await db.cliente.create({ data: { nombre: 'Cliente F5', telefono: randomUUID(), direccion: 'Calle 1', barrio: 'Centro', activo: true } })).id
    await cargarMatriz()
  })
  afterAll(disconnect)

  describe('paridad: vista previa = crear = editar, en ambos canales y en los límites de tramo', () => {
    for (const canal of ['PUNTO', 'DOMICILIO'] as const) {
      for (const cant of LIMITES) {
        it(`${canal} · ${cant} pacas → $${esperado(canal, cant)} por unidad`, async () => {
          const precio = esperado(canal, cant)
          auth.user.id = adminId
          auth.user.role = 'ADMIN'
          const prev = await vistaPrevia(req('pedidos/preview', { clienteId, canal, items: [{ producto: 'PACA_AGUA', cantidad: cant }] }))
          expect(prev.status).toBe(200)
          const pj = await prev.json() as { calculation: { total: number; items: Array<{ producto: string; precioUnitario: number }> } }
          expect(pj.calculation.total).toBe(precio * cant)
          expect(pj.calculation.items.find((i) => i.producto === 'PACA_AGUA')?.precioUnitario).toBe(precio)

          const res = await crearPedido(canal, cant)
          expect(res.status).toBe(201)
          const { pedido } = await res.json() as { pedido: { id: string; total: number } }
          expect(Number(pedido.total)).toBe(precio * cant)
          const item = await itemDe(pedido.id)
          expect(Number(item.precio)).toBe(precio)
          expect(Number(item.subtotal)).toBe(precio * cant)
          expect(item.precioOrigen).not.toBe('manual')

          // Editar a la cantidad del límite vecino: se recalcula con el tramo y el canal del pedido.
          const otra = vecino(cant)
          const ed = await editar(req(`pedidos/${pedido.id}`, { items: [{ producto: 'PACA_AGUA', cantidad: otra }] }, 'PUT'), ctx(pedido.id))
          expect(ed.status, JSON.stringify(await ed.clone().json())).toBe(200)
          expect(Number((await itemDe(pedido.id)).precio)).toBe(esperado(canal, otra))
          expect(Number((await db.pedido.findUniqueOrThrow({ where: { id: pedido.id } })).total)).toBe(esperado(canal, otra) * otra)
        })
      }
    }
  })

  describe('reintentos y cambio de tarifa (offline)', () => {
    it('repetir el mismo envío (mismo offlineId) deja UN pedido con el mismo precio', async () => {
      const offlineId = randomUUID()
      const antes = await db.pedido.count()
      const r1 = await crearPedido('DOMICILIO', 3, offlineId)
      const r2 = await crearPedido('DOMICILIO', 3, offlineId)
      expect([r1.status, r2.status]).toEqual([201, 200])
      const a = (await r1.json() as { pedido: { id: string } }).pedido.id
      const b = (await r2.json() as { pedido: { id: string } }).pedido.id
      expect(b).toBe(a)
      expect(await db.pedido.count()).toBe(antes + 1)
      expect(Number((await itemDe(a)).precio)).toBe(3000)
    })

    it('un cambio de tarifa DESPUÉS de crear no reprecia el pedido ya guardado ni su reintento', async () => {
      const offlineId = randomUUID()
      const r1 = await crearPedido('PUNTO', 3, offlineId)
      const id = (await r1.json() as { pedido: { id: string } }).pedido.id
      expect(Number((await itemDe(id)).precio)).toBe(2800)
      try {
        await cargarMatriz([{ canal: 'PUNTO', cantMin: 1, cantMax: 3, precio: 2900 }, ...MATRIZ.slice(1)])
        const r2 = await crearPedido('PUNTO', 3, offlineId)
        expect(r2.status).toBe(200)
        expect(Number((await itemDe(id)).precio)).toBe(2800) // sigue el precio con el que se creó
        const nuevo = await crearPedido('PUNTO', 3) // un pedido NUEVO sí toma la tarifa vigente
        const nid = (await nuevo.json() as { pedido: { id: string } }).pedido.id
        expect(Number((await itemDe(nid)).precio)).toBe(2900)
      } finally {
        await cargarMatriz()
      }
    })
  })

  describe('la comisión depende de las unidades, no del precio', () => {
    it('mismas unidades entregadas con precio de tabla y con precio a mano → misma comisión del día', async () => {
      auth.user.id = adminId
      auth.user.role = 'ADMIN'
      const HOY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
      const TARIFA = 400
      const repartidor = async () => db.trabajador.create({ data: { nombre: `Repartidor F5 ${randomUUID()}`, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION', comRepartAgua: TARIFA } })
      const entregado = async (trabajadorId: string, precioManual?: number) => {
        const res = await crear(req('pedidos', { clienteId, canal: 'DOMICILIO', items: [{ producto: 'PACA_AGUA', cantidad: 5, ...(precioManual ? { precioManual } : {}) }], offlineId: randomUUID() }))
        expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
        const id = (await res.json() as { pedido: { id: string } }).pedido.id
        await db.pedido.update({ where: { id }, data: { estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', cPacaAguaEnt: 5, entregadoAt: startOfDayBogota(HOY), entregadoPorId: trabajadorId } })
        await db.pedidoItem.updateMany({ where: { pedidoId: id }, data: { cantEntrega: 5 } })
        return id
      }
      const a = await repartidor()
      const b = await repartidor()
      await entregado(a.id) // tabla: $2.500 × 5
      await entregado(b.id, 2600) // a mano: $2.600 × 5 (≥ mínimo de su tramo; distinto del de tabla $2.500)
      const dia = await comisionDiaConEstado(db, HOY)
      const ca = dia.find((r) => r.trabajadorId === a.id)
      const cb = dia.find((r) => r.trabajadorId === b.id)
      expect(ca?.entregasAgua).toBe(5)
      expect(cb?.entregasAgua).toBe(5)
      expect(ca?.total).toBe(5 * TARIFA)
      expect(cb?.total).toBe(ca?.total)
    })
  })
})
