// @tests #1060 F4a — caso «fiado no cobrado» por pedido (idempotente) y cron de deudas desactivado.
// PostgreSQL real, rutas reales. Datos 100% sintéticos.
import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))

import { POST as abrirCaso } from '@/app/api/pedidos/[id]/responsabilidad/route'
import { POST as cron } from '@/app/api/cron/generar-deudas-trabajador/route'

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const peticion = () => new NextRequest('http://localhost/api/pedidos/x/responsabilidad', { method: 'POST' })
const como = (u: { id: string; role: string }) => { auth.user.id = u.id; auth.user.role = u.role }

describe('#1060 F4a · caso «fiado no cobrado» por pedido', () => {
  let admin: { id: string; role: string }, asistente: { id: string; role: string }, clienteId: string

  async function pedido(o: { saldo: number; estadoEntrega?: 'ENTREGADO' | 'PENDIENTE'; embarqueId?: string; dias?: number }) {
    const total = 10_000
    return db.pedido.create({
      data: {
        clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', total, totalPagado: total - o.saldo, saldo: o.saldo,
        estadoEntrega: o.estadoEntrega ?? 'ENTREGADO', estado: 'ENTREGADO', estadoPago: o.saldo > 0 ? 'PARCIAL' : 'PAGADO',
        embarqueId: o.embarqueId, createdAt: new Date(Date.now() - (o.dias ?? 0) * 86_400_000),
        items: { create: [{ producto: 'PACA_AGUA', cantPedido: 4, cantEntrega: 4, precio: 2500, subtotal: 10_000 }] },
      },
    })
  }

  beforeAll(async () => {
    await resetAndSeed()
    const a = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
    const s = await db.user.findUniqueOrThrow({ where: { username: 'asistente' } })
    admin = { id: a.id, role: 'ADMIN' }
    asistente = { id: s.id, role: 'ASISTENTE' }
    clienteId = (await db.cliente.create({ data: { nombre: 'Cliente', apellido: 'Fiado', telefono: randomUUID() } })).id
  })
  afterAll(disconnect)

  it('un pedido entregado con saldo abre UN caso con su pedido, cliente y monto (201), sin crear deuda ni mover el saldo', async () => {
    como(asistente)
    const p = await pedido({ saldo: 7_000 })
    const antes = { deudas: await db.deudaTrabajador.count() }
    const res = await abrirCaso(peticion(), ctx(p.id))
    expect(res.status).toBe(201)
    const j = await res.json() as { caso: { id: string; montoEstimado: number; pedidoId: string }; deduped: boolean }
    expect(j.deduped).toBe(false)
    const caso = await db.responsibilityCase.findUniqueOrThrow({ where: { id: j.caso.id } })
    expect(caso).toMatchObject({ tipo: 'FIADO_NO_COBRADO', pedidoId: p.id, clienteId, estado: 'ABIERTA', trabajadorId: null })
    expect(Number(caso.montoEstimado)).toBe(7_000)
    expect(caso.descripcion).toContain(`Pedido #${p.numero}`)
    expect(await db.deudaTrabajador.count()).toBe(antes.deudas)
    expect(Number((await db.pedido.findUniqueOrThrow({ where: { id: p.id } })).saldo)).toBe(7_000)
  })

  it('repetirlo (y varias solicitudes a la vez) deja un solo caso', async () => {
    como(admin)
    const p = await pedido({ saldo: 3_000 })
    const respuestas = await Promise.all(Array.from({ length: 5 }, () => abrirCaso(peticion(), ctx(p.id))))
    const estados = respuestas.map((r) => r.status).sort()
    expect(estados.filter((s) => s === 201)).toHaveLength(1)
    expect(estados.filter((s) => s === 200)).toHaveLength(4)
    expect(await db.responsibilityCase.count({ where: { tipo: 'FIADO_NO_COBRADO', pedidoId: p.id } })).toBe(1)
    const ids = new Set((await Promise.all(respuestas.map((r) => r.json()))).map((j: { caso: { id: string } }) => j.caso.id))
    expect(ids.size).toBe(1)
  })

  it('pedido inexistente → 404; no entregado → 409; sin saldo → 409; no se crea ningún caso', async () => {
    como(admin)
    const antes = await db.responsibilityCase.count()
    expect((await abrirCaso(peticion(), ctx('no-existe'))).status).toBe(404)
    const pendiente = await pedido({ saldo: 5_000, estadoEntrega: 'PENDIENTE' })
    const r1 = await abrirCaso(peticion(), ctx(pendiente.id))
    expect(r1.status).toBe(409)
    expect(JSON.stringify(await r1.json())).toContain('PEDIDO_NO_ENTREGADO')
    const pagado = await pedido({ saldo: 0 })
    const r2 = await abrirCaso(peticion(), ctx(pagado.id))
    expect(r2.status).toBe(409)
    expect(JSON.stringify(await r2.json())).toContain('PEDIDO_SIN_SALDO')
    expect(await db.responsibilityCase.count()).toBe(antes)
  })

  it('un rol sin permiso recibe 403 y no se crea nada', async () => {
    como({ id: admin.id, role: 'REPARTIDOR' })
    const p = await pedido({ saldo: 2_000 })
    const antes = await db.responsibilityCase.count()
    expect((await abrirCaso(peticion(), ctx(p.id))).status).toBe(403)
    expect(await db.responsibilityCase.count()).toBe(antes)
  })

  it('los casos sin pedido (otros tipos) no chocan entre sí en el índice único', async () => {
    await db.responsibilityCase.create({ data: { tipo: 'FALTANTE_CAJA', descripcion: 'a', clienteId } })
    await expect(db.responsibilityCase.create({ data: { tipo: 'FALTANTE_CAJA', descripcion: 'b', clienteId } })).resolves.toBeTruthy()
  })

  describe('cron generar-deudas-trabajador (desactivado)', () => {
    const llamarCron = (secreto?: string) =>
      cron(new NextRequest('http://localhost/api/cron/generar-deudas-trabajador', { method: 'POST', headers: secreto ? { 'x-cron-secret': secreto } : {} }))

    it('con el secreto responde «desactivado» y NO crea deudas aunque haya un fiado vencido que antes lo habría disparado', async () => {
      process.env.CRON_SECRET = 'secreto-de-prueba'
      const trabajador = await db.trabajador.create({ data: { nombre: 'Repartidor F4a', rol: 'REPARTIDOR', usaMoto: true } })
      const embarque = await db.embarque.create({ data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'CERRADO', baseDinero: 0 } })
      await pedido({ saldo: 4_000, embarqueId: embarque.id, dias: 30 })
      const antes = await db.deudaTrabajador.count()
      const res = await llamarCron('secreto-de-prueba')
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ success: true, deshabilitado: true, candidatas: 0, nuevas: [] })
      expect(await db.deudaTrabajador.count()).toBe(antes)
    })

    it('sin secreto sigue respondiendo 401', async () => {
      process.env.CRON_SECRET = 'secreto-de-prueba'
      expect((await llamarCron()).status).toBe(401)
    })
  })
})
