// @tests #630 F1 / #746 / #297 — Producción usa el día Bogotá semiabierto [00:00, 00:00 del siguiente).
// Un embarque cerrado en el último instante del día (con microsegundos, como los guarda PostgreSQL)
// pertenece a ese día; uno de las 00:00:00 del día siguiente, no. Handlers y PostgreSQL reales; datos sintéticos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { GET as previewProduccion } from '@/app/api/produccion/preview/route'
import { POST as crearProduccion } from '@/app/api/produccion/route'
import { todayInBogota } from '@/lib/date-helpers'

const json = { 'Content-Type': 'application/json' }

function diaSiguiente(dia: string): string {
  const [a, m, d] = dia.split('-').map(Number)
  return new Date(Date.UTC(a, m - 1, d + 1)).toISOString().slice(0, 10)
}

async function repartidor(comRepartAgua: number) {
  return testPrisma.trabajador.create({ data: {
    nombre: `Repartidor ${randomUUID().slice(0, 8)}`, rol: 'REPARTIDOR', usaMoto: true,
    tipoPago: 'COMISION', comRepartAgua, comRepartHielo: 0,
  } })
}

/** Embarque cerrado con `fecha` fijada en SQL, para conservar microsegundos que un Date de JS no tiene. */
async function embarqueEn(instanteSql: string, trabajadorId: string, pacasAgua: number, estado: 'CERRADO' | 'ABIERTO' = 'CERRADO') {
  const e = await testPrisma.embarque.create({ data: { trabajadorId, estado, baseDinero: 0, pacasAgua } })
  await testPrisma.$executeRawUnsafe(`UPDATE "Embarque" SET fecha = $1::timestamptz WHERE id = $2`, instanteSql, e.id)
  return e
}

async function limpiar() {
  await testPrisma.produccionItem.deleteMany({})
  await testPrisma.produccion.deleteMany({})
  await testPrisma.cierreDia.deleteMany({})
  await testPrisma.embarque.deleteMany({})
}

describe('#630 F1 / #746 — borde del día en Producción', () => {
  let adminId: string
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(disconnect)
  beforeEach(async () => {
    await limpiar()
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
  })

  it('vista previa: cuenta el embarque de las 23:59:59.999500 y no el de las 00:00 del día siguiente', async () => {
    const dia = '2026-03-24'
    const r = await repartidor(100)
    await embarqueEn(`${dia}T08:00:00-05:00`, r.id, 10)
    await embarqueEn(`${dia}T23:59:59.999500-05:00`, r.id, 7)
    await embarqueEn(`${diaSiguiente(dia)}T00:00:00-05:00`, r.id, 50)

    const res = await previewProduccion(new NextRequest(`http://localhost/api/produccion/preview?fecha=${dia}`))
    expect(res.status).toBe(200)
    const body = await res.json()
    const fila = body.repartidores.find((x: { id: string }) => x.id === r.id)
    expect(fila.entregasAgua).toBe(17)
  })

  it('vista previa: un embarque abierto del último instante sí marca embarques abiertos del día', async () => {
    const dia = '2026-03-25'
    const r = await repartidor(100)
    await embarqueEn(`${dia}T23:59:59.999900-05:00`, r.id, 3, 'ABIERTO')
    const res = await previewProduccion(new NextRequest(`http://localhost/api/produccion/preview?fecha=${dia}`))
    expect((await res.json()).embarquesAbiertos).toBe(true)

    const resSig = await previewProduccion(new NextRequest(`http://localhost/api/produccion/preview?fecha=${diaSiguiente(dia)}`))
    expect((await resSig.json()).embarquesAbiertos).toBe(false)
  })

  it('alta: la comisión de reparto guardada incluye el embarque del último instante y no el del día siguiente', async () => {
    const dia = todayInBogota()
    const ayer = new Date(Date.parse(`${dia}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
    const r = await repartidor(100)
    // Producción de ayer (alta atrasada dentro de la ventana de 30 días): el embarque de hoy a las 00:00 no le pertenece.
    await embarqueEn(`${ayer}T23:59:59.999500-05:00`, r.id, 4)
    await embarqueEn(`${dia}T00:00:00-05:00`, r.id, 9)
    const s = await testPrisma.trabajador.create({ data: {
      nombre: `Sellador ${randomUUID().slice(0, 8)}`, rol: 'SELLADOR', tipoPago: 'COMISION',
      comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330,
    } })
    const res = await crearProduccion(new NextRequest('http://localhost/api/produccion', {
      method: 'POST', headers: json,
      body: JSON.stringify({ turno: 'MANANA', trabajadorId: s.id, fecha: ayer,
        items: [{ producto: 'PACA_AGUA', producido: 5 }, { producto: 'PACA_HIELO', producido: 0 }] }),
    }))
    expect(res.status).toBe(201)
    const id = (await res.json()).produccion.id as string
    const p = await testPrisma.produccion.findUniqueOrThrow({ where: { id } })
    expect(Number(p.comRepartTotal)).toBe(400) // 4 pacas × $100; no 13 × $100
  })
})
