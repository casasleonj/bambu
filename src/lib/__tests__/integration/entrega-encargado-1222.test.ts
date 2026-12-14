// @tests #1222 fase 2 — entrega al encargado del efectivo cobrado después del cierre. Nadie escribe montos:
// el servidor relee los cobros de ese día, acepta solo efectivo pendiente y calcula el total; un cobro se
// entrega una sola vez (también con dos solicitudes a la vez); solo ADMIN; el cierre guardado no cambia.
// También: el sobrante a saldo a favor (que la caja ya cuenta) aparece en la lista. Handlers y PostgreSQL
// reales; datos sintéticos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => {}) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { GET as leerCierre } from '@/app/api/cierre/route'
import { GET as encargados, POST as entregar } from '@/app/api/cierre/entregas-encargado/route'
import { GET as estadoHoy } from '@/app/api/cierre/estado-hoy/route'
import { todayStringBogota } from '@/lib/dates'

const DIA = '2026-03-24'
const hora = (hhmm: string) => new Date(`${DIA}T${hhmm}:00-05:00`)
const HORA_CIERRE = hora('18:00')

let adminId: string
let martaId: string
let juanId: string
let inactivoId: string
const ids: Record<string, string> = {}

const sesion = (id: string, role: string) => mockAuth.mockResolvedValue({ user: { id, role }, expires: '2099-01-01T00:00:00.000Z' })
const usuario = (nombre: string, rol: 'ADMIN' | 'ASISTENTE', activo = true) =>
  testPrisma.user.create({ data: { username: `${nombre.toLowerCase()}-${randomUUID().slice(0, 6)}`, password: 'x', nombre, rol, activo } })

async function pedido(nombre: string, fecha: Date, total: number) {
  const cliente = await testPrisma.cliente.create({ data: { nombre, telefono: randomUUID(), direccion: 'Prueba', activo: true } })
  return testPrisma.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha, entregadoAt: fecha,
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total, totalPagado: 0, saldo: total,
  } })
}
/** Pago registrado por `quien` (la base pone «quién registró» con el usuario de la transacción). */
const pagar = (quien: string | null, pedidoId: string, metodo: 'EFECTIVO' | 'NEQUI', monto: number, cuando: Date, recibidoPorId?: string) =>
  testPrisma.$transaction(async tx => {
    if (quien) await tx.$executeRaw`SELECT set_config('app.user_id', ${quien}, true)`
    return tx.pago.create({ data: { pedidoId, monto, metodo, createdAt: cuando, recibidoPorId: recibidoPorId ?? null } })
  })

async function post(body: Record<string, unknown>) {
  const res = await entregar(new NextRequest('http://localhost/api/cierre/entregas-encargado', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fecha: DIA, ...body }),
  }))
  return { status: res.status, body: await res.json() as Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
}

type Fila = {
  pagoId: string | null; ingresoSaldoFavorId: string | null; tipo: string; responsable: string; registradoPor: string | null
  neto: number; entregable: boolean; entrega: { encargado: string } | null
}
async function cobros() {
  const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
  expect(res.status).toBe(200)
  const body = await res.json()
  return body.cierre.postCierre.cobros as { filas: Fila[]; totales: Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
}
const fila = (f: { filas: Fila[] }, id: string) => f.filas.find(x => x.pagoId === id || x.ingresoSaldoFavorId === id)!

describe('#1222 fase 2 — entrega al encargado del efectivo después del cierre', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    martaId = (await usuario('Marta', 'ADMIN')).id
    juanId = (await usuario('Juan', 'ASISTENTE')).id
    inactivoId = (await usuario('Pedro', 'ADMIN', false)).id
    const luis = await testPrisma.trabajador.create({ data: { nombre: 'Luis', rol: 'REPARTIDOR', usaMoto: true } })

    const manana = await pedido('Pedro Gómez', hora('08:00'), 60000)
    ids.antes = (await pagar(juanId, manana.id, 'EFECTIVO', 1000, hora('10:00'))).id // antes del cierre: no se lista
    ids.juan1 = (await pagar(juanId, manana.id, 'EFECTIVO', 20000, hora('18:30'))).id
    ids.legado = (await pagar(null, manana.id, 'EFECTIVO', 2000, hora('18:35'))).id // dato sin sesión: «Oficina»
    ids.juan2 = (await pagar(juanId, manana.id, 'EFECTIVO', 8000, hora('18:45'))).id
    ids.calle = (await pagar(adminId, manana.id, 'EFECTIVO', 5000, hora('18:50'), luis.id)).id
    ids.nequi = (await pagar(juanId, manana.id, 'NEQUI', 15000, hora('19:05'))).id
    const cliente = await testPrisma.cliente.findFirstOrThrow({ where: { nombre: 'Pedro Gómez' } })
    ids.saldo = (await testPrisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${juanId}, true)`
      return tx.ingresoSaldoFavor.create({ data: { clienteId: cliente.id, metodo: 'EFECTIVO', monto: 3000, origen: 'PAGAR_FIADO', createdAt: hora('19:10') } })
    })).id
    ids.otroDia = (await pagar(juanId, manana.id, 'EFECTIVO', 4000, new Date('2026-03-25T08:00:00-05:00'))).id

    await testPrisma.cierreDia.create({ data: {
      fecha: new Date(`${DIA}T05:00:00.000Z`), cerradoPor: adminId, horaCierre: HORA_CIERRE,
      efectivo: 500000, reporte: { _version: '1.0' },
    } })
  })
  afterAll(disconnect)
  beforeEach(() => sesion(adminId, 'ADMIN'))

  it('lista también el sobrante a saldo a favor y dice quién registró y quién tiene el dinero', async () => {
    const c = await cobros()
    expect(fila(c, ids.saldo)).toMatchObject({ tipo: 'SALDO_A_FAVOR', registradoPor: 'Juan', responsable: 'Juan', entregable: true, neto: 3000 })
    expect(fila(c, ids.juan1)).toMatchObject({ registradoPor: 'Juan', responsable: 'Juan', entregable: true })
    expect(fila(c, ids.legado)).toMatchObject({ registradoPor: null, responsable: 'Oficina' })
    expect(fila(c, ids.calle)).toMatchObject({ responsable: 'Luis' })
    expect(fila(c, ids.nequi)).toMatchObject({ entregable: false })
    expect(c.filas.some(f => f.pagoId === ids.antes || f.pagoId === ids.otroDia)).toBe(false)
    expect(c.totales).toMatchObject({ efectivo: 38000, digital: 15000, entregado: 0, porEntregar: 38000 })
    expect(c.totales.porEntregarPorResponsable).toEqual([
      expect.objectContaining({ responsable: 'Juan', total: 31000, cantidad: 3 }),
      expect.objectContaining({ responsable: 'Luis', total: 5000, cantidad: 1 }),
      expect.objectContaining({ responsable: 'Oficina', total: 2000, cantidad: 1 }),
    ])
  })

  it('la lista de encargados trae solo personas activas', async () => {
    const res = await encargados()
    expect(res.status).toBe(200)
    const lista = (await res.json()).encargados as Array<{ id: string; nombre: string }>
    expect(lista.map(e => e.id)).toContain(martaId)
    expect(lista.map(e => e.id)).not.toContain(inactivoId)
  })

  it('quien no es ADMIN no puede marcar una entrega ni ver la lista; no se guarda nada', async () => {
    sesion(juanId, 'ASISTENTE')
    expect((await post({ encargadoId: martaId, pagoIds: [ids.juan1] })).status).toBe(403)
    expect((await encargados()).status).toBe(403)
    expect(await testPrisma.entregaEncargado.count()).toBe(0)
  })

  it('rechaza lo que no se entrega: digital, cobros fuera de la ventana, día sin cierre, encargado inactivo', async () => {
    const nequi = await post({ encargadoId: martaId, pagoIds: [ids.nequi] })
    expect(nequi.status).toBe(422)
    expect(nequi.body.error.message).toMatch(/digitales no se entregan/)
    expect((await post({ encargadoId: martaId, pagoIds: [ids.antes] })).status).toBe(422)
    expect((await post({ encargadoId: martaId, pagoIds: [ids.otroDia] })).status).toBe(422)
    expect((await post({ encargadoId: martaId, pagoIds: [ids.juan1], fecha: '2026-03-23' })).status).toBe(409)
    expect((await post({ encargadoId: inactivoId, pagoIds: [ids.juan1] })).status).toBe(422)
    expect((await post({ encargadoId: martaId })).status).toBe(400)
    expect(await testPrisma.entregaEncargado.count()).toBe(0)
  })

  it('entrega los cobros marcados con el total que calcula el servidor (un monto enviado se ignora)', async () => {
    const r = await post({ encargadoId: martaId, pagoIds: [ids.juan1, ids.juan2], ingresoSaldoFavorIds: [ids.saldo], total: 1 })
    expect(r.status).toBe(201)
    expect(r.body.entrega).toMatchObject({ total: 31000, cantidad: 3, encargado: 'Marta' })
    const guardada = await testPrisma.entregaEncargado.findUniqueOrThrow({ where: { id: r.body.entrega.id }, include: { items: true } })
    expect(Number(guardada.total)).toBe(31000)
    expect(guardada.registradaPorId).toBe(adminId)
    expect(guardada.encargadoId).toBe(martaId)
    expect(guardada.items.map(i => Number(i.monto)).sort((a, b) => a - b)).toEqual([3000, 8000, 20000])

    const c = await cobros()
    expect(fila(c, ids.juan1)).toMatchObject({ entregable: false, entrega: expect.objectContaining({ encargado: 'Marta' }) })
    expect(c.totales).toMatchObject({ entregado: 31000, porEntregar: 7000 })
    expect(c.totales.porEntregarPorResponsable.map((g: { responsable: string }) => g.responsable)).toEqual(['Luis', 'Oficina'])
  })

  it('un cobro ya entregado no se entrega otra vez (doble clic): 409 con a quién se entregó', async () => {
    const antes = await testPrisma.entregaEncargado.count()
    const r = await post({ encargadoId: adminId, pagoIds: [ids.juan1] })
    expect(r.status).toBe(409)
    expect(r.body.error.message).toMatch(/ya estaba marcado como entregado a Marta/)
    expect(await testPrisma.entregaEncargado.count()).toBe(antes)
  })

  it('dos solicitudes a la vez con el mismo cobro: solo una se guarda', async () => {
    const antes = await testPrisma.entregaEncargado.count()
    const [a, b] = await Promise.all([
      post({ encargadoId: martaId, pagoIds: [ids.calle] }),
      post({ encargadoId: martaId, pagoIds: [ids.calle] }),
    ])
    expect([a.status, b.status].sort()).toEqual([201, 409])
    expect(await testPrisma.entregaEncargado.count()).toBe(antes + 1)
    expect(await testPrisma.entregaEncargadoItem.count({ where: { pagoId: ids.calle } })).toBe(1)
  })

  it('el Reporte Jefes del día trae la página 04 con lo entregado y lo que falta, sin cambiar 01 a 03', async () => {
    const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
    const reporte = (await res.json()).cierre.reporteJefes as { secciones: { numero: string; subtitulo: string; bloques: { tipo: string; filas?: { celdas: string[] }[] }[] }[] }
    expect(reporte.secciones.map(s => s.numero)).toEqual(['01', '02', '03', '04'])
    const s04 = reporte.secciones[3]
    expect(s04.subtitulo).toBe('04 · Lo que entró después de las 6:00 p. m. No cambia el cierre.')
    const total = s04.bloques.find(b => b.tipo === 'tabla')!.filas!.at(-1)!.celdas
    const f = await cobros()
    const p = (n: number) => `$${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`
    expect(total).toEqual(['Efectivo después del cierre', p(f.totales.efectivo), `Entregado ${p(f.totales.entregado)}`, `Por entregar ${p(f.totales.porEntregar)}`])
    expect(f.totales.entregado).toBeGreaterThan(0)
  })

  it('el aviso de día cerrado: sin cierre de hoy dice que no; con cierre de hoy da la hora; no da cifras', async () => {
    sesion(juanId, 'ASISTENTE')
    const hoy = todayStringBogota()
    expect(await (await estadoHoy()).json()).toEqual({ success: true, hoy, cerrado: false, horaCierre: null })
    const horaHoy = new Date(`${hoy}T18:15:00-05:00`)
    await testPrisma.cierreDia.create({ data: {
      fecha: new Date(`${hoy}T05:00:00.000Z`), cerradoPor: adminId, horaCierre: horaHoy, efectivo: 1234, reporte: {},
    } })
    expect(await (await estadoHoy()).json()).toEqual({ success: true, hoy, cerrado: true, horaCierre: horaHoy.toISOString() })
    mockAuth.mockResolvedValue(null)
    expect((await estadoHoy()).status).toBe(401)
  })

  it('no toca el cierre guardado', async () => {
    const guardado = await testPrisma.cierreDia.findUniqueOrThrow({ where: { fecha: new Date(`${DIA}T05:00:00.000Z`) } })
    expect(Number(guardado.efectivo)).toBe(500000)
    expect(guardado.reporte).toEqual({ _version: '1.0' })
  })
})
