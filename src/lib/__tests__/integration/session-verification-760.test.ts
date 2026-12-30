import { beforeAll, afterAll, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { resetAndSeed } from './setup'
import { enforceSessionLimit, verifyActiveSession, revokeSession, sessionExists, sesionSseVigente } from '@/lib/session-store'
import { getSessionMaxAgeMs } from '@/lib/session-limits'
import { SessionUnavailableError } from '@/lib/session-status'
import type { Role } from '@/lib/constants'

const owned: string[] = []
async function account(role: Role = 'ADMIN') {
  const user = await prisma.user.create({ data: { username: `session760-${randomUUID()}`, password: 'not-used-for-login', nombre: 'Prueba', rol: role } })
  owned.push(user.id)
  const sessionId = randomUUID()
  await enforceSessionLimit({ usuarioId: user.id, rol: role, newSessionId: sessionId, slidingMaxAgeMs: getSessionMaxAgeMs(role) })
  return { user, sessionId }
}

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? '')
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Tests de sesiones solo en PostgreSQL local')
  await resetAndSeed()
})
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: owned } } })
  await prisma.$disconnect()
})

it('renews the database window on human activity without an independent token deadline', async () => {
  const { user, sessionId } = await account()
  await prisma.sesionActiva.update({ where: { sessionId }, data: { lastActive: new Date(Date.now() - 120000), expiresAt: new Date(Date.now() + 60000) } })
  const result = await verifyActiveSession(sessionId, user.id, { humanActivity: true })
  expect(result.status).toBe('valid')
  if (result.status !== 'valid') throw new Error('Expected valid session')
  const row = await prisma.sesionActiva.findUniqueOrThrow({ where: { sessionId } })
  expect(result.expiresAt).toBe(row.expiresAt.getTime())
  expect(result.expiresAt).toBeGreaterThan(Date.now() + 4 * 3600000 - 10000)
})

it('never revives an expired or deleted session', async () => {
  const { user, sessionId } = await account()
  await prisma.sesionActiva.update({ where: { sessionId }, data: { expiresAt: new Date(Date.now() - 1000) } })
  expect(await verifyActiveSession(sessionId, user.id)).toEqual({ status: 'invalid' })
  await revokeSession(sessionId)
  expect(await verifyActiveSession(sessionId, user.id)).toEqual({ status: 'invalid' })
  expect(await prisma.sesionActiva.count({ where: { sessionId } })).toBe(0)
})

it('rejects a different owner without deleting the legitimate session', async () => {
  const { user, sessionId } = await account()
  expect(await verifyActiveSession(sessionId, 'different-user')).toEqual({ status: 'invalid' })
  expect((await verifyActiveSession(sessionId, user.id)).status).toBe('valid')
})

it('does not inherit the six-hour window after REPARTIDOR becomes ADMIN', async () => {
  const { user, sessionId } = await account('REPARTIDOR')
  await prisma.user.update({ where: { id: user.id }, data: { rol: 'ADMIN' } })
  const result = await verifyActiveSession(sessionId, user.id)
  expect(result.status).toBe('valid')
  if (result.status !== 'valid') throw new Error('Expected valid session')
  expect(result.maxAgeMs).toBe(4 * 3600000)
  expect(result.user.role).toBe('ADMIN')
  expect(result.expiresAt).toBeLessThanOrEqual(Date.now() + 4 * 3600000)
  expect((await prisma.sesionActiva.findUniqueOrThrow({ where: { sessionId } })).rol).toBe('ADMIN')
})

it('reconciles the lower limit without dropping the current session', async () => {
  const { user, sessionId } = await account()
  await enforceSessionLimit({ usuarioId: user.id, rol: 'ADMIN', newSessionId: randomUUID(), slidingMaxAgeMs: getSessionMaxAgeMs('ADMIN') })
  await prisma.user.update({ where: { id: user.id }, data: { rol: 'REPARTIDOR' } })
  expect((await verifyActiveSession(sessionId, user.id)).status).toBe('valid')
  expect(await prisma.sesionActiva.count({ where: { usuarioId: user.id } })).toBe(1)
  expect(await sessionExists(sessionId)).toBe(true)
})

it('deactivation invalidates all observed credentials and reactivation does not recreate them', async () => {
  const { user, sessionId } = await account()
  await prisma.user.update({ where: { id: user.id }, data: { activo: false } })
  expect(await verifyActiveSession(sessionId, user.id)).toEqual({ status: 'invalid' })
  expect(await prisma.sesionActiva.count({ where: { usuarioId: user.id } })).toBe(0)
  await prisma.user.update({ where: { id: user.id }, data: { activo: true } })
  expect(await verifyActiveSession(sessionId, user.id)).toEqual({ status: 'invalid' })
})

it('missing table is unavailable, never valid or a permanent invalidation', async () => {
  const { user, sessionId } = await account()
  await prisma.$executeRawUnsafe('ALTER TABLE "SesionActiva" RENAME TO "SesionActiva_qa760_unavailable"')
  try {
    expect(await verifyActiveSession(sessionId, user.id)).toEqual({ status: 'unavailable' })
    await expect(revokeSession(sessionId)).rejects.toBeInstanceOf(SessionUnavailableError)
  } finally {
    await prisma.$executeRawUnsafe('ALTER TABLE "SesionActiva_qa760_unavailable" RENAME TO "SesionActiva"')
  }
  expect((await verifyActiveSession(sessionId, user.id)).status).toBe('valid')
})

it('revocation wins over concurrent renewals without inserting a replacement row', async () => {
  const { user, sessionId } = await account()
  await prisma.sesionActiva.update({ where: { sessionId }, data: { lastActive: new Date(Date.now() - 120000) } })
  await Promise.all([...[1, 2, 3, 4].map(() => verifyActiveSession(sessionId, user.id)), revokeSession(sessionId)])
  expect(await verifyActiveSession(sessionId, user.id)).toEqual({ status: 'invalid' })
  expect(await prisma.sesionActiva.count({ where: { sessionId } })).toBe(0)
})

it.each(['ADMIN', 'ASISTENTE'] as const)('4h de inactividad humana para %s: polling no cambia lastActive y actividad sí', async role => {
  const { user, sessionId } = await account(role)
  const base = new Date(Date.now() - 3 * 3600000)
  const vence = new Date(base.getTime() + 4 * 3600000)
  await prisma.sesionActiva.update({ where: { sessionId }, data: { lastActive: base, expiresAt: vence } })
  for (let n = 0; n < 3; n++) expect((await verifyActiveSession(sessionId, user.id)).status).toBe('valid')
  expect(await prisma.sesionActiva.findUniqueOrThrow({ where: { sessionId } })).toMatchObject({ lastActive: base, expiresAt: vence })
  const actividad = await verifyActiveSession(sessionId, user.id, { humanActivity: true })
  expect(actividad.status).toBe('valid')
  const actualizada = await prisma.sesionActiva.findUniqueOrThrow({ where: { sessionId } })
  expect(actualizada.lastActive.getTime()).toBeGreaterThan(base.getTime())
  expect(actualizada.expiresAt.getTime() - actualizada.lastActive.getTime()).toBe(4 * 3600000)
  await prisma.sesionActiva.update({ where: { sessionId }, data: { lastActive: new Date(Date.now() - 4 * 3600000 - 1000), expiresAt: new Date(Date.now() - 1000) } })
  expect(await verifyActiveSession(sessionId, user.id, { humanActivity: true })).toEqual({ status: 'invalid' })
})

it('al adoptar 4h, una fila antigua vigente amplía el plazo desde lastActive sin reactivarla', async () => {
  const { user, sessionId } = await account()
  const base = new Date(Date.now() - 10 * 60000)
  await prisma.sesionActiva.update({ where: { sessionId }, data: { lastActive: base, expiresAt: new Date(base.getTime() + 30 * 60000) } })
  expect((await verifyActiveSession(sessionId, user.id)).status).toBe('valid')
  expect(await prisma.sesionActiva.findUniqueOrThrow({ where: { sessionId } })).toMatchObject({
    lastActive: base, expiresAt: new Date(base.getTime() + 4 * 3600000),
  })
})

it.each(['ADMIN', 'ASISTENTE'] as const)('dos sesiones por %s: A/B/C/D sin actividad expulsan A y B, actividad A altera LRU', async role => {
  const inicial = await account(role)
  const otro = await account(role)
  const usuarioId = inicial.user.id
  const crear = async () => {
    const id = randomUUID()
    const r = await enforceSessionLimit({ usuarioId, rol: role, newSessionId: id, slidingMaxAgeMs: getSessionMaxAgeMs(role) })
    return { id, r }
  }
  const b = await crear()
  const now = Date.now()
  await prisma.sesionActiva.update({ where: { sessionId: inicial.sessionId }, data: { createdAt: new Date(now - 120000), lastActive: new Date(now - 120000) } })
  await prisma.sesionActiva.update({ where: { sessionId: b.id }, data: { createdAt: new Date(now - 60000), lastActive: new Date(now - 60000) } })
  await verifyActiveSession(inicial.sessionId, usuarioId) // polling: no alterar orden
  const c = await crear()
  expect(c.r.evictedSessionIds).toEqual([inicial.sessionId])
  const d = await crear()
  expect(d.r.evictedSessionIds).toEqual([b.id])
  expect((await verifyActiveSession(c.id, usuarioId)).status).toBe('valid')
  expect((await verifyActiveSession(d.id, usuarioId)).status).toBe('valid')
  expect((await verifyActiveSession(otro.sessionId, otro.user.id)).status).toBe('valid')
  // C se reanuda por actividad humana, por lo tanto D es la menos activa.
  await prisma.sesionActiva.update({ where: { sessionId: c.id }, data: { lastActive: new Date(now - 180000) } })
  await prisma.sesionActiva.update({ where: { sessionId: d.id }, data: { lastActive: new Date(now - 60000) } })
  await verifyActiveSession(c.id, usuarioId, { humanActivity: true })
  const e = await crear()
  expect(e.r.evictedSessionIds).toEqual([d.id])
  expect((await verifyActiveSession(c.id, usuarioId)).status).toBe('valid')
  expect(await prisma.sesionActiva.count({ where: { usuarioId } })).toBe(2)
})

it('inicios concurrentes nunca elevan el límite de ADMIN por encima de dos ni afectan otra cuenta', async () => {
  const primero = await account('ADMIN')
  const otro = await account('ADMIN')
  const ids = Array.from({length: 3}, () => randomUUID())
  const resultado = await Promise.allSettled(ids.map(newSessionId => enforceSessionLimit({
    usuarioId: primero.user.id, rol: 'ADMIN', newSessionId, slidingMaxAgeMs: getSessionMaxAgeMs('ADMIN'),
  })))
  // Serializable puede devolver error transitorio tras agotar sus reintentos,
  // pero jamás aceptar una tercera sesión vigente.
  expect(resultado.filter(r => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(2)
  const filas = await prisma.sesionActiva.findMany({ where: { usuarioId: primero.user.id } })
  expect(filas).toHaveLength(2)
  expect((await verifyActiveSession(otro.sessionId, otro.user.id)).status).toBe('valid')
})

it('cambio REPARTIDOR → ADMIN después de cinco horas revoca en PostgreSQL y no revive al volver al rol anterior', async () => {
  const { user, sessionId } = await account('REPARTIDOR')
  const anterior = new Date(Date.now() - 5 * 3600000)
  await prisma.sesionActiva.update({ where: { sessionId }, data: {
    lastActive: anterior, expiresAt: new Date(anterior.getTime() + 6 * 3600000),
  } })
  await prisma.user.update({ where: { id: user.id }, data: { rol: 'ADMIN' } })
  expect(await verifyActiveSession(sessionId, user.id)).toEqual({ status: 'invalid' })
  expect(await prisma.sesionActiva.count({ where: { sessionId } })).toBe(0)
  await prisma.user.update({ where: { id: user.id }, data: { rol: 'REPARTIDOR' } })
  expect(await verifyActiveSession(sessionId, user.id, { humanActivity: true })).toEqual({ status: 'invalid' })
})

it('#1362 SSE read-only revalidation follows current role without renewing session',async()=>{
  const {user,sessionId}=await account()
  const antes=await prisma.sesionActiva.findUniqueOrThrow({where:{sessionId}})
  expect(await sesionSseVigente(sessionId,user.id,'ADMIN')).toBe(true)
  expect(await sesionSseVigente(sessionId,'otro','ADMIN')).toBe(false)
  await prisma.user.update({where:{id:user.id},data:{rol:'REPARTIDOR'}})
  expect(await sesionSseVigente(sessionId,user.id,'ADMIN')).toBe(false)
  expect(await prisma.sesionActiva.findUniqueOrThrow({where:{sessionId}})).toEqual(antes)
  const nueva=await verifyActiveSession(sessionId,user.id)
  expect(nueva.status).toBe('valid')
  expect(await sesionSseVigente(sessionId,user.id,'REPARTIDOR')).toBe(true)
})
it('#1362 SSE rejects inactive user, password change, expired/deleted session',async()=>{
  const {user,sessionId}=await account('REPARTIDOR')
  expect(await sesionSseVigente(sessionId,user.id,'REPARTIDOR')).toBe(true)
  await prisma.user.update({where:{id:user.id},data:{activo:false}})
  expect(await sesionSseVigente(sessionId,user.id,'REPARTIDOR')).toBe(false)
  await prisma.user.update({where:{id:user.id},data:{activo:true,mustChangePassword:true}})
  expect(await sesionSseVigente(sessionId,user.id,'REPARTIDOR')).toBe(false)
  await prisma.user.update({where:{id:user.id},data:{mustChangePassword:false,credencialVersion:{increment:1}}})
  expect(await sesionSseVigente(sessionId,user.id,'REPARTIDOR')).toBe(false)
  await prisma.sesionActiva.update({where:{sessionId},data:{credencialVersion:1,expiresAt:new Date(0)}})
  expect(await sesionSseVigente(sessionId,user.id,'REPARTIDOR')).toBe(false)
  await revokeSession(sessionId)
  expect(await sesionSseVigente(sessionId,user.id,'REPARTIDOR')).toBe(false)
})
