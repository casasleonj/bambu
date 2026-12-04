// @tests integration #988 — cambio obligatorio de contraseña, ejecutando los handlers reales.
//
// Este es el recorrido que faltaba: el defecto original pasó todos los controles
// porque las pruebas existentes inspeccionaban el texto del código y el E2E no
// enviaba el formulario. Aquí se ejecuta el endpoint contra la base real.
//
// Escenarios cubiertos de la matriz adversarial del issue:
//  - reset normal → sesión vigente → cambio sin repetir la temporal → desbloqueo
//  - sesión anterior al reset → rechazo (no puede quedarse con la cuenta)
//  - nueva igual a la temporal → rechazo sin mutación
//  - confirmación distinta → rechazo sin mutación
//  - reset concurrente tras el login → la sesión deja de valer

import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { NextRequest } from 'next/server'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))

import { testPrisma as db, resetAndSeed, disconnect } from './setup'
import { PUT as cambiarPassword } from '@/app/api/auth/force-password-change/route'

/** Crea una cuenta con contraseña temporal y una sesión ligada a esa credencial. */
async function crearCuentaConTemporal(opciones?: { versionSesion?: number }) {
  const secreto = `Tmp-${randomUUID()}`
  const user = await db.user.create({
    data: {
      username: `u988-${randomUUID().slice(0, 12)}`,
      password: await bcrypt.hash(secreto, 10),
      nombre: 'Syn',
      apellido: 'Tética',
      rol: 'ASISTENTE',
      activo: true,
      mustChangePassword: true,
      credencialVersion: 3,
    },
  })
  const sessionId = randomUUID()
  await db.sesionActiva.create({
    data: {
      usuarioId: user.id,
      sessionId,
      rol: user.rol,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      credencialVersion: opciones?.versionSesion ?? user.credencialVersion,
    },
  })
  return { user, sessionId, secreto }
}

function peticion(body: unknown) {
  return new NextRequest('http://localhost/api/auth/force-password-change', {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('#988 · cambio obligatorio de contraseña', () => {
  beforeAll(async () => {
    await resetAndSeed()
  })

  afterAll(async () => {
    await disconnect()
  })

  it('permite cambiar sin enviar la contraseña actual y desbloquea la cuenta', async () => {
    const { user, sessionId, secreto } = await crearCuentaConTemporal()
    mockAuth.mockResolvedValue({
      user: { id: user.id, role: 'ASISTENTE', sessionId, mustChangePassword: true },
      expires: '2099-01-01',
    })

    const nueva = 'NuevaClave-988'
    const res = await cambiarPassword(peticion({ newPassword: nueva, confirmNewPassword: nueva }))
    expect(res.status).toBe(200)

    const despues = await db.user.findUnique({
      where: { id: user.id },
      select: { mustChangePassword: true, password: true, credencialVersion: true },
    })
    expect(despues?.mustChangePassword).toBe(false)
    expect(despues?.credencialVersion).toBe(4)
    expect(await bcrypt.compare(nueva, despues!.password)).toBe(true)
    expect(await bcrypt.compare(secreto, despues!.password)).toBe(false)

    // La sesión que ejecutó el cambio sigue siendo válida (no fuerza otro login).
    const sesion = await db.sesionActiva.findUnique({ where: { sessionId } })
    expect(sesion?.credencialVersion).toBe(4)
  })

  it('RECHAZA una sesión emitida antes de un reset: no puede quedarse con la cuenta', async () => {
    // La sesión se autenticó con la versión 2; la cuenta ya está en la 3 (reset posterior).
    const { user, sessionId } = await crearCuentaConTemporal({ versionSesion: 2 })
    mockAuth.mockResolvedValue({
      user: { id: user.id, role: 'ASISTENTE', sessionId, mustChangePassword: true },
      expires: '2099-01-01',
    })

    const res = await cambiarPassword(peticion({ newPassword: 'Intruso-988', confirmNewPassword: 'Intruso-988' }))
    expect(res.status).toBe(401)

    const despues = await db.user.findUnique({
      where: { id: user.id },
      select: { mustChangePassword: true, credencialVersion: true },
    })
    // Sin mutación: sigue bloqueado y en la misma versión.
    expect(despues?.mustChangePassword).toBe(true)
    expect(despues?.credencialVersion).toBe(3)
  })

  it('rechaza una sesión histórica sin versión asignada (-1)', async () => {
    const { user, sessionId } = await crearCuentaConTemporal({ versionSesion: -1 })
    mockAuth.mockResolvedValue({
      user: { id: user.id, role: 'ASISTENTE', sessionId, mustChangePassword: true },
      expires: '2099-01-01',
    })
    const res = await cambiarPassword(peticion({ newPassword: 'Otra-988', confirmNewPassword: 'Otra-988' }))
    expect(res.status).toBe(401)
  })

  it('rechaza una sesión que no existe en el servidor', async () => {
    const { user } = await crearCuentaConTemporal()
    mockAuth.mockResolvedValue({
      user: { id: user.id, role: 'ASISTENTE', sessionId: randomUUID(), mustChangePassword: true },
      expires: '2099-01-01',
    })
    const res = await cambiarPassword(peticion({ newPassword: 'Fantasma-988', confirmNewPassword: 'Fantasma-988' }))
    expect(res.status).toBe(401)
  })

  it('rechaza la nueva igual a la temporal sin mutar', async () => {
    const { user, sessionId, secreto } = await crearCuentaConTemporal()
    mockAuth.mockResolvedValue({
      user: { id: user.id, role: 'ASISTENTE', sessionId, mustChangePassword: true },
      expires: '2099-01-01',
    })
    const res = await cambiarPassword(peticion({ newPassword: secreto, confirmNewPassword: secreto }))
    expect(res.status).toBe(400)
    const despues = await db.user.findUnique({ where: { id: user.id }, select: { mustChangePassword: true } })
    expect(despues?.mustChangePassword).toBe(true)
  })

  it('rechaza cuando la confirmación no coincide', async () => {
    const { user, sessionId } = await crearCuentaConTemporal()
    mockAuth.mockResolvedValue({
      user: { id: user.id, role: 'ASISTENTE', sessionId, mustChangePassword: true },
      expires: '2099-01-01',
    })
    const res = await cambiarPassword(peticion({ newPassword: 'UnaClave-988', confirmNewPassword: 'OtraClave-988' }))
    expect(res.status).toBe(400)
    const despues = await db.user.findUnique({ where: { id: user.id }, select: { mustChangePassword: true } })
    expect(despues?.mustChangePassword).toBe(true)
  })

  it('si la cuenta cambia de credencial después del login, el cambio se rechaza (concurrencia)', async () => {
    const { user, sessionId } = await crearCuentaConTemporal()
    // Simula un reset administrativo ocurrido después de que el usuario inició sesión.
    await db.user.update({
      where: { id: user.id },
      data: { credencialVersion: 4, password: await bcrypt.hash('Reset-Adm-988', 10) },
    })
    mockAuth.mockResolvedValue({
      user: { id: user.id, role: 'ASISTENTE', sessionId, mustChangePassword: true },
      expires: '2099-01-01',
    })
    const res = await cambiarPassword(peticion({ newPassword: 'Tarde-988', confirmNewPassword: 'Tarde-988' }))
    expect(res.status).toBe(401)
    const despues = await db.user.findUnique({ where: { id: user.id }, select: { credencialVersion: true } })
    expect(despues?.credencialVersion).toBe(4)
  })
})
