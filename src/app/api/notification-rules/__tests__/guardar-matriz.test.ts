import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { NOTIFICATION_EVENT_META } from '@/lib/notifications/event-types'

const mocks = vi.hoisted(() => ({
  admin: true,
  transaction: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
  createMany: vi.fn(),
  findMany: vi.fn(),
  audit: vi.fn(),
}))

vi.mock('@/lib/auth-check', () => ({
  requireAuth: async () => ({ user: { id: 'actor-sintetico', role: mocks.admin ? 'ADMIN' : 'ASISTENTE' } }),
  requireRole: async () => mocks.admin ? undefined : new Response('{}', { status: 403 }),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  $transaction: mocks.transaction,
  notificationRule: { findMany: mocks.findMany },
} }))
vi.mock('@/lib/audit', () => ({ logAudit: mocks.audit }))

const matriz = Object.keys(NOTIFICATION_EVENT_META).map(eventType => ({
  eventType,
  enabled: eventType !== 'CASO_ALTA',
  roles: eventType === 'PEDIDO_UBICACION_DESACTUALIZADA' ? ['CONTADOR'] : [],
  targetUserIds: eventType === 'PEDIDO_ENTREGADO' ? ['persona-a', 'persona-b'] : [],
}))

const request = (rules: unknown) => new NextRequest('http://localhost/api/notification-rules', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules }),
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.admin = true
  mocks.upsert.mockImplementation(async ({ where }) => ({ id: where.eventType }))
  mocks.deleteMany.mockResolvedValue({ count: 0 })
  mocks.createMany.mockResolvedValue({ count: 2 })
  mocks.findMany.mockResolvedValue(matriz)
  mocks.audit.mockResolvedValue(undefined)
  mocks.transaction.mockImplementation(async (cb) => cb({
    notificationRule: { upsert: mocks.upsert },
    notificationRuleTargetUser: { deleteMany: mocks.deleteMany, createMany: mocks.createMany },
  }))
})

describe('PUT /api/notification-rules', () => {
  it('persiste toda la matriz en la misma transacción, personas específicas y evento apagado', async () => {
    const { PUT } = await import('../route')
    const respuesta = await PUT(request(matriz))
    expect(respuesta.status).toBe(200)
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.upsert).toHaveBeenCalledTimes(matriz.length)
    expect(mocks.deleteMany).toHaveBeenCalledTimes(matriz.length)
    expect(mocks.createMany).toHaveBeenCalledWith({
      data: [{ ruleId: 'PEDIDO_ENTREGADO', userId: 'persona-a' }, { ruleId: 'PEDIDO_ENTREGADO', userId: 'persona-b' }],
      skipDuplicates: true,
    })
    for (const tipo of ['EXCEPCION_CREDITO_SOLICITADA', 'EXCEPCION_CREDITO_RESUELTA', 'PEDIDO_UBICACION_DESACTUALIZADA']) {
      expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { eventType: tipo } }))
    }
    expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { eventType: 'CASO_ALTA' }, update: { enabled: false, roles: [] },
    }))
    expect((await respuesta.json()).rules).toEqual(matriz)
  })
  it('rechaza evento inválido sin tocar ninguna regla de la matriz', async () => {
    const { PUT } = await import('../route')
    const respuesta = await PUT(request([...matriz, { eventType: 'NO_EXISTE', enabled: true, roles: [], targetUserIds: [] }]))
    expect(respuesta.status).toBe(400)
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
  it('un asistente no puede guardar reglas', async () => {
    mocks.admin = false
    const { PUT } = await import('../route')
    expect((await PUT(request(matriz))).status).toBe(403)
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})
