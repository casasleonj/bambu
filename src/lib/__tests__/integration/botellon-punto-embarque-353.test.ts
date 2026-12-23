// @tests #353 — un pedido de botellón en punto (7.500: el cliente lo trae y se lo lleva) no sale en un embarque.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect, getAdminUser } from './setup'

const sesion = vi.hoisted(() => ({ id: '' }))
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: { id: sesion.id, role: 'ADMIN' } })),
  requireRole: vi.fn(async () => ({ user: { id: sesion.id, role: 'ADMIN' } })),
  requireOwnership: vi.fn(async () => true),
}))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...args: A) => R) => fn, revalidateTag: vi.fn(), revalidatePath: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { crearPedidoUseCase } from '@/modules/pedidos'
import { POST as enviar } from '@/app/api/pedidos/[id]/enviar/route'
import { PUT as asignarBloque } from '@/app/api/embarques/[id]/route'

describe('#353 · el botellón en punto no entra en un embarque', () => {
  beforeAll(async () => { await resetAndSeed(); sesion.id = (await getAdminUser()).id })
  afterAll(disconnect)

  async function pedido(canal: 'PUNTO' | 'DOMICILIO', producto: 'BOTELLON' | 'PACA_AGUA') {
    const cliente = await db.cliente.create({ data: { nombre: 'Cliente botellón punto', telefono: randomUUID(), direccion: 'Calle 1', barrio: 'Centro' } })
    return (await crearPedidoUseCase.execute({ clienteId: cliente.id, canal, origen: 'PEDIDO',
      createdById: sesion.id, createdByRole: 'ADMIN', offlineId: randomUUID(),
      items: [{ producto, cantidad: 1 }] })).pedido
  }
  async function mision() {
    const t = await db.trabajador.create({ data: { nombre: `Rep 353p ${randomUUID().slice(0, 6)}`, rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 2000 } })
    return db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'ABIERTO' } })
  }
  const asignar = (pedidoId: string, embarqueId: string) => enviar(new NextRequest(`http://localhost/api/pedidos/${pedidoId}/enviar`, {
    method: 'POST', body: JSON.stringify({ embarqueId, offlineId: randomUUID() }),
  }), { params: Promise.resolve({ id: pedidoId }) })
  const bloque = (pedidoIds: string[], embarqueId: string) => asignarBloque(new NextRequest(`http://localhost/api/embarques/${embarqueId}`, {
    method: 'PUT', body: JSON.stringify({ pedidoIds, offlineId: randomUUID() }),
  }), { params: Promise.resolve({ id: embarqueId }) })
  const codigo = async (r: Response) => ((await r.json()) as { error?: { code?: string } }).error?.code

  it('enviar un botellón en punto a un embarque se rechaza con un mensaje para la oficina', async () => {
    const p = await pedido('PUNTO', 'BOTELLON'), e = await mision()
    const r = await asignar(p.id, e.id)
    expect(r.status).toBe(422)
    expect(await codigo(r)).toBe('PEDIDO_BOTELLON_EN_PUNTO')
    expect((await db.pedido.findUniqueOrThrow({ where: { id: p.id } })).embarqueId).toBeNull()
  })

  it('la asignación en bloque tampoco lo deja pasar, ni a los demás de la misma selección', async () => {
    const punto = await pedido('PUNTO', 'BOTELLON'), domicilio = await pedido('DOMICILIO', 'BOTELLON'), e = await mision()
    const r = await bloque([domicilio.id, punto.id], e.id)
    expect(r.status).toBe(422)
    expect(await codigo(r)).toBe('PEDIDO_BOTELLON_EN_PUNTO')
    expect(await db.pedido.count({ where: { embarqueId: e.id } })).toBe(0)
  })

  it('el botellón a domicilio sí sale, y un pedido en punto sin botellón sigue como antes', async () => {
    const domicilio = await pedido('DOMICILIO', 'BOTELLON'), puntoAgua = await pedido('PUNTO', 'PACA_AGUA'), e = await mision()
    expect((await asignar(domicilio.id, e.id)).status).toBe(201)
    expect((await asignar(puntoAgua.id, e.id)).status).toBe(201)
  })
})
