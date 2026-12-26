// @tests #353 — Productos guarda el precio «Domicilio con recogida» del botellón con la ruta real y PostgreSQL.
// Solo el botellón lo tiene, nunca por debajo de «Domicilio desde la planta», y se puede quitar (null).
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn(), revalidatePath: vi.fn() }))

import { PUT as actualizar } from '@/app/api/productos/route'

const put = (body: unknown) =>
  actualizar(new NextRequest('http://localhost/api/productos', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
const codigo = async (res: Response) => String(((await res.json()) as { error?: { code?: string } }).error?.code ?? '')

describe('#353 · Productos: precio del botellón con recogida', () => {
  let botellonId: string, aguaId: string
  beforeAll(async () => {
    await resetAndSeed()
    auth.user.id = (await db.user.findUniqueOrThrow({ where: { username: 'admin' } })).id
    const botellon = await db.producto.update({ where: { codigo: 'BOTELLON' }, data: { aplicaDomicilio: true, precioBase: 7_500, sobreCostoDomicilio: 0, precioRecogidaDomicilio: null } })
    botellonId = botellon.id
    aguaId = (await db.producto.findUniqueOrThrow({ where: { codigo: 'PACA_AGUA' } })).id
    await db.precioVolumen.updateMany({ where: { productoId: botellonId }, data: { activo: false } })
    await db.precioVolumen.createMany({ data: [
      { productoId: botellonId, cantMin: 1, cantMax: null, precio: 7_500, canal: 'PUNTO', activo: true },
      { productoId: botellonId, cantMin: 1, cantMax: null, precio: 8_500, canal: 'DOMICILIO', activo: true },
    ] })
  })
  afterAll(disconnect)

  it('guarda 10.000 en el botellón y lo puede quitar', async () => {
    expect((await put({ productoId: botellonId, precioRecogidaDomicilio: 10_000 })).status).toBe(200)
    expect(Number((await db.producto.findUniqueOrThrow({ where: { id: botellonId } })).precioRecogidaDomicilio)).toBe(10_000)
    expect((await put({ productoId: botellonId, precioRecogidaDomicilio: null })).status).toBe(200)
    expect((await db.producto.findUniqueOrThrow({ where: { id: botellonId } })).precioRecogidaDomicilio).toBeNull()
  })

  it('rechaza un precio con recogida menor que «Domicilio desde la planta» y no guarda', async () => {
    const res = await put({ productoId: botellonId, precioRecogidaDomicilio: 8_000 })
    expect([res.status, await codigo(res)]).toEqual([422, 'RECOGIDA_MENOR_QUE_PLANTA'])
    expect((await db.producto.findUniqueOrThrow({ where: { id: botellonId } })).precioRecogidaDomicilio).toBeNull()
  })

  it('rechaza el precio con recogida en otro producto', async () => {
    const res = await put({ productoId: aguaId, precioRecogidaDomicilio: 10_000 })
    expect([res.status, await codigo(res)]).toEqual([422, 'RECOGIDA_SOLO_BOTELLON'])
    expect((await db.producto.findUniqueOrThrow({ where: { id: aguaId } })).precioRecogidaDomicilio).toBeNull()
  })

  it('solo el administrador cambia precios', async () => {
    const original = auth.user.role
    auth.user.role = 'ASISTENTE'
    try {
      expect((await put({ productoId: botellonId, precioRecogidaDomicilio: 10_000 })).status).toBe(403)
    } finally { auth.user.role = original }
  })
})
