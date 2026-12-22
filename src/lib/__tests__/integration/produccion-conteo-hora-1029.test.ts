// @tests #1029 HU-03-B — Producción guarda la hora del conteo final y una corrección que no vuelve a contar no mueve
// esa hora ni la foto de ventas (antes cualquier edición refrescaba `ventas` y rompía el cuadre del turno).
// Handlers y PostgreSQL reales; datos sintéticos.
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
import { PUT as editarProduccion } from '@/app/api/produccion/[id]/route'

let adminId: string
const json = { 'Content-Type': 'application/json' }
const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', { method: 'POST', headers: json, body: JSON.stringify(body) })
const put = (id: string, body: unknown) => new NextRequest(`http://localhost/api/produccion/${id}`, { method: 'PUT', headers: json, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const item = (id: string, producto: string) => testPrisma.produccionItem.findFirstOrThrow({ where: { produccionId: id, producto } })

async function venta(agua: number) {
  const cliente = await testPrisma.cliente.create({
    data: { nombre: `Sintético ${randomUUID()}`, telefono: randomUUID(), direccion: 'Prueba', activo: true },
  })
  const ahora = new Date()
  await testPrisma.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: ahora, entregadoAt: ahora,
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 10000, saldo: 10000, totalPagado: 0,
    cPacaAguaEnt: agua,
  } })
}

async function limpiar() {
  await testPrisma.produccionItem.deleteMany({})
  await testPrisma.produccion.deleteMany({})
  await testPrisma.cierreDia.deleteMany({})
  await testPrisma.pedido.deleteMany({})
  await testPrisma.config.deleteMany({ where: { clave: { in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO', 'STOCK_INI_BOTELLON', 'STOCK_ESTIMADO_HOY'] } } })
}

describe('#1029 HU-03-B — hora del conteo final en Producción', () => {
  beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id })
  afterAll(disconnect)
  beforeEach(async () => {
    await limpiar()
    mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' }, expires: '2099-01-01T00:00:00.000Z' })
  })

  const alta = async (finAgua: number | null) => {
    const s = await testPrisma.trabajador.create({
      data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
    })
    const res = await crearProduccion(post({
      turno: 'MANANA', trabajadorId: s.id, obs: 'prueba',
      items: [{ producto: 'PACA_AGUA', producido: 100, stockFinFisico: finAgua }, { producto: 'PACA_HIELO', producido: 0 }],
    }))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    return (await res.json()).produccion.id as string
  }

  it('con conteo final guarda la hora del conteo; sin conteo la deja vacía', async () => {
    const antes = Date.now()
    const id = await alta(80)
    const a = await item(id, 'PACA_AGUA')
    expect(a.conteoFinalAt).not.toBeNull()
    expect(a.conteoFinalAt!.getTime()).toBeGreaterThanOrEqual(antes - 1000)
    expect((await item(id, 'PACA_HIELO')).conteoFinalAt).toBeNull()
  })

  it('corregir otra cosa no mueve la hora del conteo ni la foto de ventas', async () => {
    await venta(20)
    const id = await alta(80)
    const a0 = await item(id, 'PACA_AGUA')
    expect(a0.ventas).toBe(20)
    await venta(15) // sale después del conteo
    const res = await editarProduccion(put(id, { items: [{ producto: 'PACA_AGUA', rotas: 2 }, { producto: 'PACA_HIELO' }] }), ctx(id))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    const a1 = await item(id, 'PACA_AGUA')
    expect(a1.rotas).toBe(2)
    expect(a1.ventas).toBe(20)
    expect(a1.conteoFinalAt!.getTime()).toBe(a0.conteoFinalAt!.getTime())
    expect(a1.stockFinEsperado).toBe(a0.stockFinEsperado)
  })

  it('un conteo nuevo mueve la hora y toma las ventas de ese momento', async () => {
    await venta(20)
    const id = await alta(80)
    const a0 = await item(id, 'PACA_AGUA')
    await venta(15)
    await new Promise((r) => setTimeout(r, 20))
    const res = await editarProduccion(put(id, { items: [{ producto: 'PACA_AGUA', stockFinFisico: 65 }, { producto: 'PACA_HIELO' }] }), ctx(id))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    const a1 = await item(id, 'PACA_AGUA')
    expect(a1.ventas).toBe(35)
    expect(a1.conteoFinalAt!.getTime()).toBeGreaterThan(a0.conteoFinalAt!.getTime())
  })

  it('repetir el mismo conteo no es un conteo nuevo', async () => {
    const id = await alta(80)
    const a0 = await item(id, 'PACA_AGUA')
    await venta(5)
    const res = await editarProduccion(put(id, { items: [{ producto: 'PACA_AGUA', stockFinFisico: 80 }, { producto: 'PACA_HIELO' }] }), ctx(id))
    expect(res.status).toBe(200)
    const a1 = await item(id, 'PACA_AGUA')
    expect(a1.ventas).toBe(0)
    expect(a1.conteoFinalAt!.getTime()).toBe(a0.conteoFinalAt!.getTime())
  })
})
