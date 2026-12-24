import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ findUnique: vi.fn(), updateMany: vi.fn() }))
const audit = vi.hoisted(() => vi.fn())
const calcular = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prisma', () => ({ prisma: { plantillaRecurrente: db } }))
vi.mock('@/lib/auth-check', () => ({
  requireAuth: async () => ({ user: { id: 'admin', role: 'ADMIN' } }),
  requireRole: async () => null,
  requirePermission: async () => null,
}))
vi.mock('@/lib/audit', () => ({ logAudit: audit }))
vi.mock('@/lib/recurrentes', () => ({ calcularProxGeneracion: calcular, sanitizarSaltos: vi.fn() }))
vi.mock('@/lib/recurrentes-catalogo', () => ({ leerCatalogoRecurrentes: vi.fn() }))

import { PUT } from '../route'

const id = 'plantilla'
const base = {
  id, cadaNDias: 7, activo: false, productos: [],
  ultimaGeneracion: new Date('2026-12-16T05:00:00Z'),
  proxGeneracion: new Date('2026-12-23T05:00:00Z'),
  updatedAt: new Date('2026-12-17T12:00:00Z'),
  pausaHasta: new Date('2026-12-22T05:00:00Z'),
}

function guardar(body: object) {
  return PUT(new NextRequest(`http://localhost/api/recurrentes?id=${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-17T13:00:00Z'))
  vi.clearAllMocks()
  let guardado = { ...base }
  db.findUnique.mockImplementation(async () => ({ ...guardado }))
  db.updateMany.mockImplementation(async ({ data }) => {
    guardado = { ...guardado, ...data }
    return { count: 1 }
  })
})
afterEach(() => vi.useRealTimers())

describe('PUT recurrentes: editar fecha', () => {
  it('prioriza la fecha explícita, ajusta domingo y no toca última generación o pausa', async () => {
    const res = await guardar({ cadaNDias: 3, fechaInicio: '2026-12-20', versionEsperada: base.updatedAt.toISOString() })
    expect(res.status).toBe(200)
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id, updatedAt: base.updatedAt },
      data: { cadaNDias: 3, proxGeneracion: new Date('2026-12-21T05:00:00Z') },
    })
    expect(calcular).not.toHaveBeenCalled()
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ datos: {
      cadaNDias: 3,
      proxGeneracionAnterior: '2026-12-23T05:00:00.000Z',
      proxGeneracionNueva: '2026-12-21T05:00:00.000Z',
    } }))
  })

  it('mantiene la fecha al editar notas con la misma frecuencia', async () => {
    expect((await guardar({ cadaNDias: 7, notas: 'Cambiar nota' })).status).toBe(200)
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { notas: 'Cambiar nota' } }))
    expect(calcular).not.toHaveBeenCalled()
  })

  it('mantiene la fecha de inicio al cambiar la frecuencia antes de la primera generación', async () => {
    db.findUnique.mockResolvedValueOnce({ ...base, ultimaGeneracion: null })
    expect((await guardar({ cadaNDias: 3 })).status).toBe(200)
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { cadaNDias: 3 } }))
  })

  it('rechaza hora inválida reenviada sin escribir; permite editar sin hora', async () => {
    expect((await guardar({ notas: 'Nota nueva', horaPreferida: '99:99' })).status).toBe(400)
    expect(db.updateMany).not.toHaveBeenCalled()
    db.findUnique.mockResolvedValueOnce({ ...base, horaPreferida: '99:99' })
    expect((await guardar({ notas: 'Nota nueva' })).status).toBe(200)
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { notas: 'Nota nueva' } }))
  })

  it.each(['00:00', '23:59', null])('permite actualizar hora válida o quitarla: %s', async (horaPreferida) => {
    expect((await guardar({ horaPreferida })).status).toBe(200)
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { horaPreferida } }))
  })

  it('rechaza una fecha ya procesada por adelantado', async () => {
    db.findUnique.mockResolvedValueOnce({ ...base, ultimaGeneracion: new Date('2026-12-19T05:00:00Z') })
    expect((await guardar({ fechaInicio: '2026-12-19' })).status).toBe(400)
    expect(db.updateMany).not.toHaveBeenCalled()
  })

  it('no sobreescribe la programación desde un editor desactualizado', async () => {
    expect((await guardar({ fechaInicio: '2026-12-20', versionEsperada: '2026-12-17T11:00:00.000Z' })).status).toBe(409)
    expect(db.updateMany).not.toHaveBeenCalled()
  })
})
