// #755: el alta manual no debe perder autoría ni auditoría si el cierre corre en paralelo.
// PostgreSQL real; todos los registros son sintéticos.
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { resetAndSeed, disconnect, testPrisma, getAdminUser } from './setup'
import { startOfDayInBogota } from '@/lib/date-helpers'

const actor = { id: 'pendiente', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async () => ({ user: actor })),
}))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))
// Deliberadamente NO se burla logAudit: debe persistir en la misma transacción.
import { POST } from '@/app/api/gastos/route'

function request(fecha: string, extra: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost/api/gastos', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      categoria: 'TRANSPORTE', descripcion: 'Combustible verificado #755',
      monto: 12345.67, responsable: 'Conductor', fecha, metodoPago: 'NEQUI', ...extra,
    }),
  })
}

describe('#755: creador y trazabilidad real de gastos', () => {
  beforeAll(async () => {
    await resetAndSeed()
    actor.id = (await getAdminUser()).id
  })
  afterAll(async () => { await disconnect() })

  it('conserva por separado creador y responsable, y graba CREATE en Historial', async () => {
    const response = await POST(request('2031-04-20'))
    expect(response.status).toBe(201)
    const json = await response.json()
    const gasto = await testPrisma.gasto.findUniqueOrThrow({
      where: { id: json.gasto.id },
    })
    expect(gasto.createdById).toBe(actor.id)
    expect(gasto.responsable).toBe('Conductor')
    expect(gasto.metodoPago).toBe('NEQUI')
    expect(gasto.fecha.toISOString()).toBe('2031-04-20T05:00:00.000Z')
    const events = await testPrisma.historial.findMany({
      where: { entidad: 'Gasto', registroId: gasto.id, accion: 'CREATE' },
    })
    expect(events).toHaveLength(1)
    expect(events[0].usuarioId).toBe(actor.id)
    expect(JSON.parse(events[0].datos).monto).toBe(12345.67)
    expect(JSON.parse(events[0].datos).metodoPago).toBe('NEQUI')
  })

  it('rechaza medio ausente o BONO sin registrar gasto', async () => {
    for (const metodoPago of [undefined, 'BONO']) {
      expect((await POST(request('2031-04-21', { metodoPago }))).status).toBe(400)
    }
    expect(await testPrisma.gasto.count({ where: { fecha: startOfDayInBogota('2031-04-21') } })).toBe(0)
  })

  it('reintenta el mismo comando concurrentemente sin duplicarlo y rechaza otro importe', async () => {
    const altaId = randomUUID()
    const fecha = '2031-04-22'
    const respuestas = await Promise.all([POST(request(fecha, { altaId })), POST(request(fecha, { altaId }))])
    expect(respuestas.map(r => r.status).sort()).toEqual([200, 201])
    const guardado = await testPrisma.gasto.findUniqueOrThrow({ where: { altaId } })
    expect(guardado.metodoPago).toBe('NEQUI')
    expect(await testPrisma.historial.count({ where: { entidad: 'Gasto', registroId: guardado.id, accion: 'CREATE' } })).toBe(1)
    expect((await POST(request(fecha, { altaId, monto: 50000 }))).status).toBe(409)
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(fecha), cerradoPor: actor.id } })
    expect((await POST(request(fecha, { altaId }))).status).toBe(200)
  })

  it('registra FUERA_DE_CAJA una vez, auditado y sin atribuir dinero ni medio bancario', async () => {
    const altaId = randomUUID(), fecha = '2031-04-25', extra = { altaId, metodoPago: 'FUERA_DE_CAJA' }
    expect((await POST(request(fecha, { ...extra, descripcion: 'Reversión nómina anulada - sintética' }))).status).toBe(422)
    const respuestas = await Promise.all([POST(request(fecha, extra)), POST(request(fecha, extra))])
    expect(respuestas.map(r => r.status).sort()).toEqual([200, 201])
    for (const res of respuestas) expect((await res.json()).gasto.metodoPago).toBe('FUERA_DE_CAJA')
    const guardado = await testPrisma.gasto.findUniqueOrThrow({ where: { altaId } })
    expect(guardado).toMatchObject({ metodoPago: null, fueraDeCaja: true, createdById: actor.id })
    expect(Number(guardado.monto)).toBe(12345.67)
    const auditoria = await testPrisma.historial.findMany({ where: { entidad: 'Gasto', registroId: guardado.id, accion: 'CREATE' } })
    expect(auditoria).toHaveLength(1)
    expect(JSON.parse(auditoria[0].datos).metodoPago).toBe('FUERA_DE_CAJA')
    expect((await POST(request(fecha, { altaId, metodoPago: 'EFECTIVO' }))).status).toBe(409)
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(fecha), cerradoPor: actor.id } })
    expect((await POST(request(fecha, extra))).status).toBe(200)
    expect((await POST(request(fecha, { metodoPago: 'FUERA_DE_CAJA' }))).status).toBe(409)
    await expect(testPrisma.gasto.update({ where: { id: guardado.id }, data: { metodoPago: 'NEQUI' } })).rejects.toThrow()
  })

  it('no crea ni audita gastos si la jornada ya está cerrada', async () => {
    const dia = '2031-04-19'
    await testPrisma.cierreDia.create({ data: {
      fecha: startOfDayInBogota(dia), cerradoPor: actor.id,
    } })
    const before = await testPrisma.gasto.count({ where: {
      descripcion: 'Combustible verificado #755',
      fecha: startOfDayInBogota(dia),
    } })
    const response = await POST(request(dia))
    expect(response.status).toBe(409)
    const after = await testPrisma.gasto.count({ where: {
      descripcion: 'Combustible verificado #755',
      fecha: startOfDayInBogota(dia),
    } })
    expect(after).toBe(before)
  })

  it('otra persona no puede recuperar un alta ajena reutilizando su clave', async () => {
    const altaId = randomUUID()
    const fecha = '2031-04-23'
    const creadorId = actor.id
    expect((await POST(request(fecha, { altaId }))).status).toBe(201)
    const otro = await testPrisma.user.findFirstOrThrow({ where: { id: { not: creadorId } } })
    try {
      actor.id = otro.id
      const respuesta = await POST(request(fecha, { altaId }))
      expect(respuesta.status).toBe(409)
      expect(await respuesta.json()).not.toHaveProperty('gasto')
    } finally {
      actor.id = creadorId
    }
    expect(await testPrisma.gasto.count({ where: { altaId } })).toBe(1)
  })

  it('un reintento antiguo tras corregir o anular no restaura el gasto original', async () => {
    const { PATCH } = await import('@/app/api/gastos/[id]/route')
    const altaId = randomUUID()
    const fecha = '2031-04-24'
    const creado = await (await POST(request(fecha, { altaId }))).json()
    const id: string = creado.gasto.id
    const cambiar = (body: Record<string, unknown>) => PATCH(new NextRequest(`http://localhost/api/gastos/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ id }) })
    const correccion = await cambiar({ accion: 'EDITAR', version: 0, motivo: 'Corregir medio según comprobante', categoria: 'TRANSPORTE', descripcion: 'Combustible verificado #755', monto: 12345.67, metodoPago: 'EFECTIVO' })
    expect(correccion.status).toBe(200)
    const repetido = await POST(request(fecha, { altaId }))
    expect(repetido.status).toBe(200)
    expect((await repetido.json()).gasto.metodoPago).toBe('EFECTIVO')
    const anulacion = await cambiar({ accion: 'ANULAR', version: 1, motivo: 'Duplicado del comprobante confirmado', motivoOrigen: 'REGISTRO_DUPLICADO', confirmarOperacionNoReal: true })
    expect(anulacion.status).toBe(200)
    expect((await POST(request(fecha, { altaId }))).status).toBe(200)
    const final = await testPrisma.gasto.findUniqueOrThrow({ where: { id } })
    expect(final.anuladoAt).not.toBeNull()
    expect(Number(final.monto)).toBe(0)
    expect(final.version).toBe(2)
    expect(await testPrisma.historial.count({ where: { entidad: 'Gasto', registroId: id, accion: 'CREATE' } })).toBe(1)
    expect(await testPrisma.gasto.count({ where: { altaId } })).toBe(1)
  })
})
