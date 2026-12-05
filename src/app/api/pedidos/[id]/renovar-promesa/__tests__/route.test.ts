// @tests #865 D10 — POST renovar-promesa: una vez, hasta 7 días, con motivo, solo ADMIN/ASISTENTE
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  auth: vi.fn(), role: vi.fn(), pedido: vi.fn(), update: vi.fn(), historialCount: vi.fn(), historialCreate: vi.fn(), exigibles: vi.fn(), lock: vi.fn(),
}))
vi.mock('@/lib/auth-check', () => ({ requireAuth: h.auth, requireRole: h.role }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))
vi.mock('@/lib/locks', () => ({ acquireAdvisoryLockTx: h.lock }))
vi.mock('@/lib/entregas-exigibles-db', () => ({ leerExigibles: h.exigibles }))
vi.mock('@/lib/prisma', () => {
  const tx = { pedido: { findUnique: h.pedido, update: h.update }, historial: { count: h.historialCount, create: h.historialCreate } }
  return { prisma: { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } }
})

import { POST } from '../route'

const DIA = 86_400_000
const fecha = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const peticion = (body: unknown) => new NextRequest('http://x/api/pedidos/p1/renovar-promesa', { method: 'POST', body: JSON.stringify(body) })
const ctx = { params: Promise.resolve({ id: 'p1' }) }
const vencida = () => new Date(Date.now() - 2 * DIA)

beforeEach(() => {
  vi.clearAllMocks()
  h.auth.mockResolvedValue({ user: { id: 'u1' } }); h.role.mockResolvedValue(true)
  h.pedido.mockResolvedValue({ id: 'p1', numero: 7, promesaPagoFecha: vencida(), estadoPago: 'PENDIENTE', estadoEntrega: 'ENTREGADO' })
  h.exigibles.mockResolvedValue(new Map([['p1', 50000]]))
  h.historialCount.mockResolvedValue(0)
})

describe('POST renovar-promesa', () => {
  it('renueva una vez: mueve la fecha, deja historial con motivo y actor', async () => {
    const nueva = fecha(new Date(Date.now() + 3 * DIA))
    const res = await POST(peticion({ nuevaFecha: nueva, motivo: 'El cliente paga el viernes' }), ctx)
    expect(res.status).toBe(200)
    expect(h.lock).toHaveBeenCalledOnce()
    expect(h.update.mock.calls[0][0]).toMatchObject({ where: { id: 'p1' } })
    const hist = h.historialCreate.mock.calls[0][0].data
    expect(hist).toMatchObject({ entidad: 'Pedido', registroId: 'p1', accion: 'PROMESA_RENOVADA', usuarioId: 'u1' })
    expect(JSON.parse(hist.datos).motivo).toBe('El cliente paga el viernes')
  })
  it('segunda renovación: 409 y no cambia nada', async () => {
    h.historialCount.mockResolvedValue(1)
    const res = await POST(peticion({ nuevaFecha: fecha(new Date(Date.now() + 3 * DIA)), motivo: 'otra vez' }), ctx)
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('LIMITE_RENOVACIONES')
    expect(h.update).not.toHaveBeenCalled()
  })
  it('más de 7 días después del vencimiento o fecha pasada: 409', async () => {
    const lejos = await POST(peticion({ nuevaFecha: fecha(new Date(Date.now() + 20 * DIA)), motivo: 'muy lejos' }), ctx)
    expect((await lejos.json()).error.code).toBe('EXCEDE_7_DIAS')
    const pasada = await POST(peticion({ nuevaFecha: fecha(new Date(Date.now() - DIA)), motivo: 'pasada' }), ctx)
    expect((await pasada.json()).error.code).toBe('FECHA_NO_FUTURA')
    expect(h.update).not.toHaveBeenCalled()
  })
  it('sin motivo, campos extra o fecha inválida: 400', async () => {
    const nueva = fecha(new Date(Date.now() + 3 * DIA))
    for (const body of [{ nuevaFecha: nueva }, { nuevaFecha: nueva, motivo: ' ' }, { nuevaFecha: 'mañana', motivo: 'abc' }, { nuevaFecha: nueva, motivo: 'abc', extra: 1 }]) {
      expect((await POST(peticion(body), ctx)).status).toBe(400)
    }
  })
  it('pedido pagado, sin promesa o sin saldo exigible: 409', async () => {
    const nueva = fecha(new Date(Date.now() + 3 * DIA))
    h.pedido.mockResolvedValue({ id: 'p1', numero: 7, promesaPagoFecha: vencida(), estadoPago: 'PAGADO', estadoEntrega: 'ENTREGADO' })
    expect((await POST(peticion({ nuevaFecha: nueva, motivo: 'abc' }), ctx)).status).toBe(409)
    h.pedido.mockResolvedValue({ id: 'p1', numero: 7, promesaPagoFecha: null, estadoPago: 'PENDIENTE', estadoEntrega: 'ENTREGADO' })
    expect((await POST(peticion({ nuevaFecha: nueva, motivo: 'abc' }), ctx)).status).toBe(409)
    h.pedido.mockResolvedValue({ id: 'p1', numero: 7, promesaPagoFecha: vencida(), estadoPago: 'PENDIENTE', estadoEntrega: 'ENTREGADO' })
    h.exigibles.mockResolvedValue(new Map())
    expect((await POST(peticion({ nuevaFecha: nueva, motivo: 'abc' }), ctx)).status).toBe(409)
    expect(h.update).not.toHaveBeenCalled()
  })
  it('pedido inexistente: 404; rol no permitido: se devuelve la respuesta del rol', async () => {
    h.pedido.mockResolvedValue(null)
    expect((await POST(peticion({ nuevaFecha: fecha(new Date(Date.now() + DIA)), motivo: 'abc' }), ctx)).status).toBe(404)
    h.role.mockResolvedValue(new Response('no', { status: 403 }))
    expect((await POST(peticion({ nuevaFecha: fecha(new Date(Date.now() + DIA)), motivo: 'abc' }), ctx)).status).toBe(403)
  })
})
