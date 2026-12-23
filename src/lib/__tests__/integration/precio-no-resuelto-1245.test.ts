// @tests #1245 (H-PREC-145) — una unidad cobrada nunca se guarda a $0 porque su producto no tiene
// precio. Antes: un producto activo sin precio base ni tramo resolvía 0 con origen `base` y el
// pedido, la venta libre o el habitual quedaban guardados a $0 sin aviso. PostgreSQL real, rutas y
// generación reales. Datos 100% sintéticos.
//
// Contrato:
//   - crear pedido / venta libre → 422 PRECIO_NO_RESUELTO con el nombre del producto, sin escribir nada;
//   - vista previa → canCreate=false con el mismo aviso;
//   - editar → solo las líneas que cambian se revisan (una línea vieja intacta no bloquea la edición);
//   - reenvío de algo ya guardado (mismo offlineId) → devuelve lo guardado, nunca 422;
//   - habitual → SALTADO:PRODUCTO_SIN_PRECIO, sin pedido y sin mover el calendario.
import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect, uniqueId } from './setup'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { POST as crearPedido } from '@/app/api/pedidos/route'
import { POST as vistaPrevia } from '@/app/api/pedidos/preview/route'
import { PUT as editarPedido } from '@/app/api/pedidos/[id]/route'
import { POST as ventaLibre } from '@/app/api/pedidos/venta-libre/route'
import { generarPedidosRecurrentes } from '@/lib/recurrentes'

const SIN_PRECIO = 'BOLSA_HIELO'
const NOMBRE_SIN_PRECIO = 'Bolsa de Hielo 600ml'
const PROX = new Date('2026-09-01T12:00:00Z')

const req = (method: 'POST' | 'PUT', path: string, body: unknown) =>
  new NextRequest(`http://localhost/api/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>
async function leer(res: Response): Promise<{ status: number; body: Json }> {
  return { status: res.status, body: (await res.json()) as Json }
}

describe('#1245 · producto sin precio no se cobra a $0', () => {
  let adminId: string
  let clienteId: string
  let productoId: string
  let precioBaseOriginal: number

  async function quitarPrecio() {
    await db.producto.update({ where: { id: productoId }, data: { precioBase: 0 } })
    await db.precioVolumen.updateMany({ where: { productoId }, data: { activo: false } })
  }
  async function devolverPrecio() {
    await db.producto.update({ where: { id: productoId }, data: { precioBase: precioBaseOriginal } })
    await db.precioVolumen.updateMany({ where: { productoId }, data: { activo: true } })
  }
  async function embarqueAbierto() {
    const t = await db.trabajador.create({ data: { nombre: `Rep 1245 ${randomUUID()}`, rol: 'REPARTIDOR', usaMoto: true } })
    return (await db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'ABIERTO', baseDinero: 0 } })).id
  }
  const cuerpoVentaLibre = (embarqueId: string, offlineId = randomUUID()) => ({
    clienteId, embarqueId, offlineId, gpsLat: 6.2, gpsLng: -75.5, fotoEntrega: 'data:image/jpeg;base64,/9j/AAAA',
    items: [{ producto: 'PACA_AGUA', cantidad: 1 }, { producto: SIN_PRECIO, cantidad: 2 }],
    pagos: [],
  })

  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await db.user.findUniqueOrThrow({ where: { username: 'admin' } })).id
    auth.user.id = adminId
    auth.user.role = 'ADMIN'
    clienteId = (await db.cliente.create({
      data: { nombre: 'Cliente 1245', telefono: randomUUID(), direccion: 'Calle 1245', barrio: 'Centro', activo: true, limitePedidosFiados: 999 },
    })).id
    const p = await db.producto.findUniqueOrThrow({ where: { codigo: SIN_PRECIO } })
    productoId = p.id
    precioBaseOriginal = Number(p.precioBase)
    expect(p.nombre).toBe(NOMBRE_SIN_PRECIO)
  })
  afterEach(devolverPrecio)
  afterAll(disconnect)

  describe('crear pedido', () => {
    it('rechaza (422) con el nombre del producto y no guarda nada', async () => {
      await quitarPrecio()
      const antes = await db.pedido.count()
      const r = await leer(await crearPedido(req('POST', 'pedidos', {
        clienteId, canal: 'PUNTO', offlineId: randomUUID(),
        items: [{ producto: 'PACA_AGUA', cantidad: 2 }, { producto: SIN_PRECIO, cantidad: 3 }],
      })))
      expect(r.status).toBe(422)
      expect(r.body.error.code).toBe('PRECIO_NO_RESUELTO')
      expect(r.body.error.productos).toEqual([SIN_PRECIO])
      expect(r.body.error.message).toContain(`${NOMBRE_SIN_PRECIO} no tiene precio configurado`)
      expect(await db.pedido.count()).toBe(antes)
    })

    it('con precio vuelve a guardar normal (el bloqueo es solo por la falta de precio)', async () => {
      const r = await leer(await crearPedido(req('POST', 'pedidos', {
        clienteId, canal: 'PUNTO', offlineId: randomUUID(), items: [{ producto: SIN_PRECIO, cantidad: 3 }],
      })))
      expect(r.status).toBe(201)
      const item = await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: r.body.pedido.id } })
      expect(Number(item.precio)).toBeGreaterThan(0)
    })

    it('un reenvío de un pedido ya guardado (mismo offlineId) devuelve el guardado, no 422', async () => {
      const body = { clienteId, canal: 'PUNTO', offlineId: randomUUID(), items: [{ producto: SIN_PRECIO, cantidad: 1 }] }
      const primero = await leer(await crearPedido(req('POST', 'pedidos', body)))
      expect(primero.status).toBe(201)
      await quitarPrecio()
      const reenvio = await leer(await crearPedido(req('POST', 'pedidos', body)))
      expect(reenvio.status).toBe(200)
      expect(reenvio.body.deduped).toBe(true)
      expect(reenvio.body.pedido.id).toBe(primero.body.pedido.id)
    })
  })

  describe('vista previa', () => {
    it('no deja crear y avisa con el nombre del producto', async () => {
      await quitarPrecio()
      const r = await leer(await vistaPrevia(req('POST', 'pedidos/preview', {
        clienteId, canal: 'PUNTO', items: [{ producto: 'PACA_AGUA', cantidad: 2 }, { producto: SIN_PRECIO, cantidad: 3 }],
      })))
      expect(r.status).toBe(200)
      const data = r.body.data ?? r.body
      expect(data.permissions.canCreate).toBe(false)
      const aviso = (data.warnings as Json[]).find((w) => w.code === 'PRECIO_NO_RESUELTO')
      expect(aviso?.message).toContain(`${NOMBRE_SIN_PRECIO} no tiene precio configurado`)
    })
  })

  describe('editar pedido', () => {
    async function pedidoConLinea() {
      const r = await leer(await crearPedido(req('POST', 'pedidos', {
        clienteId, canal: 'PUNTO', offlineId: randomUUID(),
        items: [{ producto: 'PACA_AGUA', cantidad: 2 }, { producto: SIN_PRECIO, cantidad: 3 }],
      })))
      expect(r.status).toBe(201)
      return r.body.pedido.id as string
    }
    const put = async (id: string, body: Json) => leer(await editarPedido(req('PUT', `pedidos/${id}`, body), { params: Promise.resolve({ id }) }))

    it('cambiar la cantidad del producto sin precio se rechaza (422) y el pedido queda igual', async () => {
      const id = await pedidoConLinea()
      await quitarPrecio()
      const items = [{ producto: 'PACA_AGUA', cantidad: 2 }, { producto: SIN_PRECIO, cantidad: 5 }]
      const simulacion = await leer(await vistaPrevia(req('POST', 'pedidos/preview', { clienteId, canal: 'PUNTO', pedidoId: id, items })))
      expect(simulacion.status).toBe(200)
      const data = simulacion.body.data ?? simulacion.body
      expect(data.permissions.canCreate).toBe(false)
      expect((data.warnings as Json[]).some(w => w.code === 'PRECIO_NO_RESUELTO')).toBe(true)
      const r = await put(id, { items })
      expect(r.status).toBe(422)
      expect(r.body.error.code).toBe('PRECIO_NO_RESUELTO')
      const item = await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: id, producto: SIN_PRECIO } })
      expect(item.cantPedido).toBe(3)
    })

    it('una línea vieja que no cambia no bloquea la edición de otra línea', async () => {
      const id = await pedidoConLinea()
      await quitarPrecio()
      const items = [{ producto: 'PACA_AGUA', cantidad: 4 }, { producto: SIN_PRECIO, cantidad: 3 }]
      const simulacion = await leer(await vistaPrevia(req('POST', 'pedidos/preview', { clienteId, canal: 'PUNTO', pedidoId: id, items })))
      expect(simulacion.status).toBe(200)
      const data = simulacion.body.data ?? simulacion.body
      expect((data.warnings as Json[]).some(w => w.code === 'PRECIO_NO_RESUELTO')).toBe(false)
      const r = await put(id, { items })
      expect(r.status).toBe(200)
      const item = await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: id, producto: SIN_PRECIO } })
      expect(Number(item.precio)).toBeGreaterThan(0)
      const proyectado = (data.calculation.items as Json[]).find(i => i.producto === SIN_PRECIO)
      expect(proyectado?.precioUnitario).toBe(Number(item.precio))
    })

    it('agregar el producto sin precio a un pedido se rechaza (422)', async () => {
      const r0 = await leer(await crearPedido(req('POST', 'pedidos', {
        clienteId, canal: 'PUNTO', offlineId: randomUUID(), items: [{ producto: 'PACA_AGUA', cantidad: 2 }],
      })))
      await quitarPrecio()
      const r = await put(r0.body.pedido.id, { items: [{ producto: 'PACA_AGUA', cantidad: 2 }, { producto: SIN_PRECIO, cantidad: 1 }] })
      expect(r.status).toBe(422)
      expect(r.body.error.code).toBe('PRECIO_NO_RESUELTO')
      expect(await db.pedidoItem.count({ where: { pedidoId: r0.body.pedido.id, producto: SIN_PRECIO } })).toBe(0)
    })
  })

  describe('venta libre', () => {
    it('rechaza (422) con el nombre del producto y no guarda nada', async () => {
      await quitarPrecio()
      const antes = await db.pedido.count()
      const r = await leer(await ventaLibre(req('POST', 'pedidos/venta-libre', cuerpoVentaLibre(await embarqueAbierto()))))
      expect(r.status).toBe(422)
      expect(r.body.error.code).toBe('PRECIO_NO_RESUELTO')
      expect(r.body.error.message).toContain(`${NOMBRE_SIN_PRECIO} no tiene precio configurado`)
      expect(await db.pedido.count()).toBe(antes)
    })

    it('un reenvío de una venta ya guardada (mismo offlineId) devuelve la guardada, no 422', async () => {
      const body = cuerpoVentaLibre(await embarqueAbierto())
      const primero = await leer(await ventaLibre(req('POST', 'pedidos/venta-libre', body)))
      expect(primero.status).toBe(201)
      await quitarPrecio()
      const reenvio = await leer(await ventaLibre(req('POST', 'pedidos/venta-libre', body)))
      expect(reenvio.status).toBe(201)
      expect(reenvio.body.pedido.id).toBe(primero.body.pedido.id)
    })
  })

  describe('pedidos habituales', () => {
    async function plantilla() {
      const c = await db.cliente.create({
        data: { nombre: `Habitual 1245 ${randomUUID()}`, telefono: randomUUID(), direccion: 'Calle 9', limitePedidosFiados: 999, activo: true },
      })
      return (await db.plantillaRecurrente.create({
        data: {
          clienteId: c.id, activo: true, cadaNDias: 7, tipo: 'ENVIO', canal: 'DOMICILIO', proxGeneracion: PROX, ultimaGeneracion: null,
          productos: { create: [{ producto: 'PACA_AGUA', cantidad: 5 }, { producto: SIN_PRECIO, cantidad: 3 }] },
        },
      })).id
    }

    it('no genera el pedido, deja SALTADO:PRODUCTO_SIN_PRECIO y no mueve el calendario', async () => {
      const plantillaId = await plantilla()
      await quitarPrecio()
      const lote = uniqueId('lote-1245')
      const opciones = { recurrenteBatchId: lote, actor: { usuarioId: adminId, proceso: 'hub' as const } }
      const r = await generarPedidosRecurrentes([{ recurrenteId: plantillaId, decision: 'NORMAL' }], PROX, opciones)
      expect(r.omitidos).toEqual([{ recurrenteId: plantillaId, motivo: 'PRODUCTO_SIN_PRECIO' }])
      expect(await db.pedido.count({ where: { idOrigen: plantillaId } })).toBe(0)
      const recibos = await db.historial.findMany({ where: { entidad: 'PlantillaRecurrente', registroId: plantillaId, accion: 'GENERACION' } })
      expect(recibos).toHaveLength(1)
      expect(JSON.parse(recibos[0].datos as string)).toMatchObject({ resultado: 'SALTADO:PRODUCTO_SIN_PRECIO' })
      const pt = await db.plantillaRecurrente.findUniqueOrThrow({ where: { id: plantillaId } })
      expect(pt.ultimaGeneracion).toBeNull()
      expect(pt.proxGeneracion?.toISOString()).toBe(PROX.toISOString())

      // Un reintento con el mismo lote devuelve el mismo motivo (lo lee del recibo).
      const reintento = await generarPedidosRecurrentes([{ recurrenteId: plantillaId, decision: 'NORMAL' }], PROX, opciones)
      expect(reintento.omitidos).toEqual([{ recurrenteId: plantillaId, motivo: 'PRODUCTO_SIN_PRECIO' }])
    })
  })
})
