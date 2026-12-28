import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getSessionMaxAgeMs } from '@/lib/session-limits'

const m = vi.hoisted(() => ({ now: new Date(), row: {} as Record<string, unknown>, update: vi.fn(), remove: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/serializable', () => ({
  executeSerializableWithRetry: async (cb: (tx: unknown) => Promise<unknown>) => cb({
    $queryRaw: async () => [{ now: m.now }],
    sesionActiva: { findUnique: async () => m.row, updateMany: m.update, deleteMany: m.remove, findMany: async () => [] },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import { verifyActiveSession } from '@/lib/session-store'

const HOUR = 3600000
const row = (role: 'ADMIN' | 'ASISTENTE' | 'REPARTIDOR' | 'CONTADOR' | 'SELLADOR', elapsed: number, duration = getSessionMaxAgeMs(role)) => {
  const lastActive = new Date(m.now.getTime() - elapsed)
  return {
    id: 'row', sessionId: 'sesion', usuarioId: 'actor', rol: role, credencialVersion: 1,
    lastActive, expiresAt: new Date(lastActive.getTime() + duration),
    usuario: { id: 'actor', rol: role, activo: true, username: 'actor', nombre: 'Persona', apellido: '', mustChangePassword: false, credencialVersion: 1 },
  }
}
beforeEach(() => {
  m.now = new Date('2026-12-28T16:00:00Z')
  vi.clearAllMocks()
  m.update.mockResolvedValue({ count: 1 })
})

describe('ventana de sesión por rol', () => {
  it.each(['ADMIN', 'ASISTENTE'] as const)('%s: 4 horas, verificaciones técnicas no amplían la expiración', async role => {
    m.row = row(role, HOUR * 4 - 1)
    const result = await verifyActiveSession('sesion', 'actor')
    expect(result).toMatchObject({ status: 'valid', maxAgeMs: 4 * HOUR, expiresAt: m.now.getTime() + 1 })
    expect(m.update).not.toHaveBeenCalled()
  })
  it.each(['ADMIN', 'ASISTENTE'] as const)('%s: al límite exacto no revive ni con actividad humana', async role => {
    m.row = row(role, HOUR * 4)
    expect(await verifyActiveSession('sesion', 'actor', { humanActivity: true })).toEqual({ status: 'invalid' })
    expect(m.update).not.toHaveBeenCalled()
  })
  it.each(['ADMIN', 'ASISTENTE'] as const)('%s: gesto genuino renueva desde reloj de servidor y actualiza LRU', async role => {
    m.row = row(role, 15 * 60000)
    const result = await verifyActiveSession('sesion', 'actor', { humanActivity: true })
    expect(result).toMatchObject({ status: 'valid', expiresAt: m.now.getTime() + 4 * HOUR })
    expect(m.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ usuarioId: 'actor', sessionId: 'sesion', expiresAt: { gt: m.now } }),
      data: { rol: role, lastActive: m.now, expiresAt: new Date(m.now.getTime() + 4 * HOUR) },
    }))
  })
  it('el primer gesto real durante el primer minuto sí modifica LRU', async () => {
    m.row = row('ADMIN', 10000)
    expect((await verifyActiveSession('sesion','actor',{humanActivity:true})).status).toBe('valid')
    expect(m.update).toHaveBeenCalledWith(expect.objectContaining({ data: {
      rol: 'ADMIN', lastActive: m.now, expiresAt: new Date(m.now.getTime() + 4 * HOUR),
    } }))
  })
  it('cambiar de rol a oficina en un poll no inventa actividad humana', async () => {
    const anterior = row('REPARTIDOR', 2 * HOUR)
    m.row = {...anterior, usuario: {...anterior.usuario, rol:'ADMIN'}}
    const result = await verifyActiveSession('sesion','actor')
    expect(result).toMatchObject({ status: 'valid', expiresAt: anterior.lastActive.getTime() + 4*HOUR })
    expect(m.update).toHaveBeenCalledWith(expect.objectContaining({data: {
      rol:'ADMIN',lastActive:anterior.lastActive,expiresAt:new Date(anterior.lastActive.getTime()+4*HOUR),
    }}))
  })
  it('si al cambiar a oficina el plazo ya venció, la sesión se revoca y no puede revivir', async () => {
    const anterior = row('REPARTIDOR', 5 * HOUR)
    m.row = {...anterior, usuario: {...anterior.usuario, rol:'ADMIN'}}
    expect(await verifyActiveSession('sesion','actor')).toEqual({status:'invalid'})
    expect(m.remove).toHaveBeenCalledWith({where:{id:'row',usuarioId:'actor',sessionId:'sesion'}})
    expect(m.update).not.toHaveBeenCalled()
  })
  it('fila legado vigente adopta 4h desde actividad anterior, no desde polling', async () => {
    m.row = row('ADMIN', 15 * 60000, 30 * 60000)
    const antes = m.row.lastActive as Date
    expect((await verifyActiveSession('sesion', 'actor')).status).toBe('valid')
    expect(m.update).toHaveBeenCalledWith(expect.objectContaining({ data: {
      rol: 'ADMIN', lastActive: antes, expiresAt: new Date(antes.getTime() + 4 * HOUR),
    } }))
  })
  it.each([['CONTADOR', 30 * 60000], ['SELLADOR', 30 * 60000], ['REPARTIDOR', 6 * HOUR]] as const)('%s conserva la política renovable anterior', async (role, maxAgeMs) => {
    m.row = row(role, 120000)
    expect(await verifyActiveSession('sesion', 'actor')).toMatchObject({ status: 'valid', maxAgeMs, expiresAt: m.now.getTime() + maxAgeMs })
    expect(m.update).toHaveBeenCalledOnce()
  })
  it('sesión revocada no se recrea tras un gesto', async () => {
    m.row = null as unknown as Record<string, unknown>
    expect(await verifyActiveSession('sesion', 'actor', { humanActivity: true })).toEqual({ status: 'invalid' })
    expect(m.update).not.toHaveBeenCalled()
  })
})
