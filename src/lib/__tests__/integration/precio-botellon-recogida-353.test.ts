// @tests #353 — los tres precios del botellón con rutas reales y PostgreSQL: en punto 7.500, domicilio desde la
// planta 8.500 y domicilio con recogida 10.000. Solo la oficina marca la recogida; el repartidor no cambia precios.
import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn(), revalidatePath: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { POST as crear } from '@/app/api/pedidos/route'
import { PUT as editar } from '@/app/api/pedidos/[id]/route'
import { POST as preview } from '@/app/api/pedidos/preview/route'

const req = (path: string, body: unknown, method = 'POST') =>
  new NextRequest(`http://localhost/api/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const codigo = (j: { error?: unknown }) => String((j.error as { code?: string } | undefined)?.code ?? '')

describe('#353 · precio del botellón según de dónde viene (rutas reales)', () => {
  let admin: { id: string; role: string }, asistente: { id: string; role: string }, repartidor: { id: string; role: string }
  let clienteId: string
  const como = (u: { id: string; role: string }) => { auth.user.id = u.id; auth.user.role = u.role }

  async function pedido(body: Record<string, unknown>) {
    const res = await crear(req('pedidos', { clienteId, offlineId: randomUUID(), ...body }))
    return { status: res.status, json: (await res.json()) as { pedido?: { id: string }; error?: unknown } }
  }
  const lineaBotellon = (pedidoId: string) => db.pedidoItem.findFirstOrThrow({ where: { pedidoId, producto: 'BOTELLON' } })

  beforeAll(async () => {
    await resetAndSeed()
    const [a, s, r] = await Promise.all(['admin', 'asistente', 'repartidor'].map((u) => db.user.findUniqueOrThrow({ where: { username: u } })))
    admin = { id: a.id, role: 'ADMIN' }
    asistente = { id: s.id, role: 'ASISTENTE' }
    repartidor = { id: r.id, role: 'REPARTIDOR' }
    clienteId = (await db.cliente.create({ data: { nombre: 'Cliente botellón 353', telefono: randomUUID(), direccion: 'Calle 1 # 2-3', barrio: 'Centro' } })).id
    // Configuración aprobada: en punto 7.500, domicilio desde la planta 8.500, domicilio con recogida 10.000.
    const botellon = await db.producto.update({
      where: { codigo: 'BOTELLON' },
      data: { aplicaDomicilio: true, precioBase: 7_500, sobreCostoDomicilio: 2_500, precioRecogidaDomicilio: 10_000 },
    })
    await db.precioVolumen.updateMany({ where: { productoId: botellon.id }, data: { activo: false } })
    await db.precioVolumen.createMany({ data: [
      { productoId: botellon.id, cantMin: 1, cantMax: null, precio: 7_500, precioMinimo: 7_500, canal: 'PUNTO', activo: true },
      { productoId: botellon.id, cantMin: 1, cantMax: null, precio: 8_500, precioMinimo: 8_500, canal: 'DOMICILIO', activo: true },
    ] })
  })
  afterAll(disconnect)

  it('en punto cobra 7.500, domicilio desde la planta 8.500 y domicilio con recogida 10.000', async () => {
    como(asistente)
    const punto = await pedido({ canal: 'PUNTO', items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    const planta = await pedido({ canal: 'DOMICILIO', items: [{ producto: 'BOTELLON', cantidad: 2 }] })
    const recogida = await pedido({ canal: 'DOMICILIO', recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 2 }] })
    expect([punto.status, planta.status, recogida.status]).toEqual([201, 201, 201])
    expect(Number((await lineaBotellon(punto.json.pedido!.id)).precio)).toBe(7_500)
    expect(Number((await lineaBotellon(planta.json.pedido!.id)).precio)).toBe(8_500)
    const linea = await lineaBotellon(recogida.json.pedido!.id)
    expect({ precio: Number(linea.precio), origen: linea.precioOrigen }).toEqual({ precio: 10_000, origen: 'recogida' })
    const guardado = await db.pedido.findUniqueOrThrow({ where: { id: recogida.json.pedido!.id } })
    expect({ recoger: guardado.recogerBotellon, total: Number(guardado.total) }).toEqual({ recoger: true, total: 20_000 })
    expect((await db.pedido.findUniqueOrThrow({ where: { id: planta.json.pedido!.id } })).recogerBotellon).toBe(false)
  })

  it('la recogida se rechaza en punto, sin botellón o sin precio configurado, y no guarda nada', async () => {
    como(asistente)
    const antes = await db.pedido.count()
    const enPunto = await pedido({ canal: 'PUNTO', recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    expect([enPunto.status, codigo(enPunto.json)]).toEqual([422, 'RECOGIDA_SOLO_DOMICILIO'])
    const sinBotellon = await pedido({ canal: 'DOMICILIO', recogerBotellon: true, items: [{ producto: 'PACA_AGUA', cantidad: 2 }] })
    expect([sinBotellon.status, codigo(sinBotellon.json)]).toEqual([422, 'RECOGIDA_SIN_BOTELLON'])
    await db.producto.update({ where: { codigo: 'BOTELLON' }, data: { precioRecogidaDomicilio: null } })
    try {
      const sinPrecio = await pedido({ canal: 'DOMICILIO', recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }] })
      expect([sinPrecio.status, codigo(sinPrecio.json)]).toEqual([422, 'RECOGIDA_SIN_PRECIO'])
    } finally {
      await db.producto.update({ where: { codigo: 'BOTELLON' }, data: { precioRecogidaDomicilio: 10_000 } })
    }
    expect(await db.pedido.count()).toBe(antes)
  })

  it('la vista previa muestra el mismo precio que se cobrará', async () => {
    como(asistente)
    const res = await preview(req('pedidos/preview', { clienteId, canal: 'DOMICILIO', recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }] }))
    expect(res.status).toBe(200)
    expect(JSON.stringify(await res.json())).toContain('10000')
  })

  it('la oficina marca o quita la recogida al editar y el precio del botellón cambia con ella', async () => {
    como(asistente)
    const creado = await pedido({ canal: 'DOMICILIO', items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    const id = creado.json.pedido!.id
    const marcar = await editar(req(`pedidos/${id}`, { recogerBotellon: true }, 'PUT'), ctx(id))
    expect(marcar.status).toBe(200)
    expect(Number((await lineaBotellon(id)).precio)).toBe(10_000)
    expect((await db.pedido.findUniqueOrThrow({ where: { id } })).recogerBotellon).toBe(true)
    const quitar = await editar(req(`pedidos/${id}`, { recogerBotellon: false }, 'PUT'), ctx(id))
    expect(quitar.status).toBe(200)
    const linea = await lineaBotellon(id)
    expect({ precio: Number(linea.precio), origen: linea.precioOrigen }).toEqual({ precio: 8_500, origen: 'volumen' })
    expect(Number((await db.pedido.findUniqueOrThrow({ where: { id } })).total)).toBe(8_500)
  })

  it('al editar, la vista previa con la recogida marcada o quitada muestra el precio que se guardará (#1252)', async () => {
    como(asistente)
    const creado = await pedido({ canal: 'DOMICILIO', items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    const id = creado.json.pedido!.id
    const vista = async (recogerBotellon: boolean) => {
      const res = await preview(req('pedidos/preview', { pedidoId: id, clienteId, canal: 'DOMICILIO', recogerBotellon, items: [{ producto: 'BOTELLON', cantidad: 1 }] }))
      expect(res.status).toBe(200)
      const json = (await res.json()) as { calculation?: { items?: Array<{ producto: string; precioUnitario: number }> } }
      return json.calculation?.items?.find((i) => i.producto === 'BOTELLON')?.precioUnitario
    }
    // Sin cambio de marca, la línea sin cambio conserva lo guardado (8.500).
    expect(await vista(false)).toBe(8_500)
    // Marcar la recogida: el guardado cobra 10.000, así que la vista previa también.
    expect(await vista(true)).toBe(10_000)
    const marcar = await editar(req(`pedidos/${id}`, { recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }] }, 'PUT'), ctx(id))
    expect(marcar.status).toBe(200)
    expect(Number((await lineaBotellon(id)).precio)).toBe(10_000)
    // Ya marcada: sin cambio, 10.000; quitarla vuelve a 8.500, igual que al guardar.
    expect(await vista(true)).toBe(10_000)
    expect(await vista(false)).toBe(8_500)
  })

  it('el repartidor no puede cambiar la recogida ni el precio', async () => {
    como(asistente)
    const creado = await pedido({ canal: 'DOMICILIO', items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    const id = creado.json.pedido!.id
    como(repartidor)
    const res = await editar(req(`pedidos/${id}`, { recogerBotellon: true }, 'PUT'), ctx(id))
    expect(res.status).toBe(403)
    const res2 = await editar(req(`pedidos/${id}`, { items: [{ producto: 'BOTELLON', cantidad: 1, precioManual: 6_000 }] }, 'PUT'), ctx(id))
    expect(res2.status).toBe(403)
    const crearComoRepartidor = await pedido({ canal: 'DOMICILIO', recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    expect(crearComoRepartidor.status).toBe(403)
    const linea = await lineaBotellon(id)
    expect(Number(linea.precio)).toBe(8_500)
    expect((await db.pedido.findUniqueOrThrow({ where: { id } })).recogerBotellon).toBe(false)
  })

  it('con el botellón ya recogido, la marca de recogida no se puede quitar', async () => {
    como(admin)
    const creado = await pedido({ canal: 'DOMICILIO', recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    const id = creado.json.pedido!.id
    const t = await db.trabajador.create({ data: { nombre: `Rep 353 ${randomUUID().slice(0, 6)}`, rol: 'REPARTIDOR', usaMoto: true } })
    const e = await db.embarque.create({ data: { trabajadorId: t.id, estado: 'EN_RUTA', baseDinero: 0 } })
    await db.embarqueMovimiento.create({ data: {
      embarqueId: e.id, tipo: 'RETORNO', producto: 'BOTELLON', cantidad: 1, origen: 'VEHICULO', destino: 'ALMACEN',
      metadata: { tipoEnvase: 'RECOGIDO', pedidoId: id, clienteId },
    } })
    const res = await editar(req(`pedidos/${id}`, { recogerBotellon: false }, 'PUT'), ctx(id))
    expect(res.status).toBe(409)
    expect(codigo((await res.json()) as { error?: unknown })).toBe('RECOGIDA_YA_REGISTRADA')
    expect(Number((await lineaBotellon(id)).precio)).toBe(10_000)
  })

  it('editar otra cosa (nota o cantidad) conserva la marca y el precio con recogida', async () => {
    como(asistente)
    const creado = await pedido({ canal: 'DOMICILIO', recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }] })
    const id = creado.json.pedido!.id
    expect((await editar(req(`pedidos/${id}`, { obs: 'tocar el timbre' }, 'PUT'), ctx(id))).status).toBe(200)
    expect((await db.pedido.findUniqueOrThrow({ where: { id } })).recogerBotellon).toBe(true)
    expect((await editar(req(`pedidos/${id}`, { items: [{ producto: 'BOTELLON', cantidad: 2 }] }, 'PUT'), ctx(id))).status).toBe(200)
    const linea = await lineaBotellon(id)
    expect({ precio: Number(linea.precio), origen: linea.precioOrigen, cant: linea.cantPedido }).toEqual({ precio: 10_000, origen: 'recogida', cant: 2 })
    const guardado = await db.pedido.findUniqueOrThrow({ where: { id } })
    expect({ recoger: guardado.recogerBotellon, total: Number(guardado.total) }).toEqual({ recoger: true, total: 20_000 })
  })

  it('con recogida marcada no se puede quitar el botellón del pedido', async () => {
    como(asistente)
    const creado = await pedido({ canal: 'DOMICILIO', recogerBotellon: true, items: [{ producto: 'BOTELLON', cantidad: 1 }, { producto: 'PACA_AGUA', cantidad: 1 }] })
    const id = creado.json.pedido!.id
    const res = await editar(req(`pedidos/${id}`, { items: [{ producto: 'PACA_AGUA', cantidad: 1 }] }, 'PUT'), ctx(id))
    expect(res.status).toBe(422)
    expect(codigo((await res.json()) as { error?: unknown })).toBe('RECOGIDA_SIN_BOTELLON')
  })
})
