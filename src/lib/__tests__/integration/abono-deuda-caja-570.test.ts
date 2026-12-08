// @tests #570 — el abono de una deuda del trabajador guarda su medio y el efectivo entra a la caja del día (Postgres real, handlers REALES):
// medio obligatorio, caja del cierre (efectivo vs otros medios), abonos sin medio fuera de la caja, día cerrado y regla V20.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: (...args: unknown[]) => unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { POST as abonarDeuda } from '@/app/api/deudas/[id]/abonar/route'
import { POST as crearDeuda } from '@/app/api/deudas/route'
import { construirResumenCierre } from '@/lib/cierre-resumen'
import { todayStringBogota, startOfDayBogota } from '@/lib/dates'
import { REGLAS, PARAMETROS_POR_DEFECTO } from '@/lib/integridad/reglas'

const HOY = todayStringBogota()
let adminId: string

const como = (role: string) => mockAuth.mockResolvedValue({ user: { id: adminId, role }, expires: '2099-01-01T00:00:00.000Z' })
const req = (url: string, body?: unknown) => new NextRequest(`http://localhost${url}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

async function trabajadorConDeuda(monto = 100_000) {
  const t = await testPrisma.trabajador.create({ data: { nombre: `Deudor ${randomUUID().slice(0, 6)}`, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION' } })
  const res = await crearDeuda(req('/api/deudas', { trabajadorId: t.id, tipo: 'PRESTAMO', monto, descripcion: 'Préstamo de prueba' }))
  return { trabajadorId: t.id, deudaId: (await res.json()).deuda.id as string }
}
const abonar = (deudaId: string, body: Record<string, unknown>) => abonarDeuda(req(`/api/deudas/${deudaId}/abonar`, body), ctx(deudaId))
const cierreHoy = async () => (await construirResumenCierre(testPrisma, HOY)).cierre
const pendiente = async (id: string) => Number((await testPrisma.deudaTrabajador.findUniqueOrThrow({ where: { id } })).montoPendiente)

describe('#570 — abono de deuda del trabajador que entra a la caja (Postgres real)', () => {
  beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id })
  afterAll(async () => { await disconnect() })
  beforeEach(() => como('ADMIN'))

  it('el medio es obligatorio: sin él (cliente anterior) no se registra nada', async () => {
    const { deudaId } = await trabajadorConDeuda()
    const res = await abonar(deudaId, { monto: 10_000 })
    expect(res.status).toBe(400)
    expect(await pendiente(deudaId)).toBe(100_000)
    expect(await testPrisma.abonoDeuda.count({ where: { deudaId } })).toBe(0)
  })

  it('abono en efectivo: baja el saldo, guarda medio y quién lo registró, y suma al efectivo de la caja de hoy', async () => {
    const { deudaId } = await trabajadorConDeuda()
    const antes = await cierreHoy()
    const res = await abonar(deudaId, { monto: 50_000, metodo: 'EFECTIVO', nota: 'Entregó en la oficina' })
    expect(res.status).toBe(201)
    expect(await pendiente(deudaId)).toBe(50_000)
    const fila = await testPrisma.abonoDeuda.findFirstOrThrow({ where: { deudaId } })
    expect(fila).toMatchObject({ metodo: 'EFECTIVO', registradoPorId: adminId })

    const despues = await cierreHoy()
    expect(Number(despues.abonosDeudaEfectivo) - Number(antes.abonosDeudaEfectivo)).toBe(50_000)
    expect(despues.abonosDeuda.some((a: { id: string; monto: number; metodo: string }) => a.id === fila.id && a.monto === 50_000 && a.metodo === 'EFECTIVO')).toBe(true)
    // No se confunde con los abonos de clientes a facturas.
    expect(despues.cobroCarteraEfectivo).toBe(antes.cobroCarteraEfectivo)
  })

  it('transferencia/Nequi/Daviplata: baja el saldo pero NO suma a la caja (solo informativo)', async () => {
    const { deudaId } = await trabajadorConDeuda()
    const antes = await cierreHoy()
    expect((await abonar(deudaId, { monto: 30_000, metodo: 'TRANSFERENCIA' })).status).toBe(201)
    expect((await abonar(deudaId, { monto: 20_000, metodo: 'NEQUI' })).status).toBe(201)
    expect(await pendiente(deudaId)).toBe(50_000)
    const despues = await cierreHoy()
    expect(despues.abonosDeudaEfectivo).toBe(antes.abonosDeudaEfectivo)
    expect(Number(despues.abonosDeudaOtrosMedios) - Number(antes.abonosDeudaOtrosMedios)).toBe(50_000)
  })

  it('un abono sin medio (anterior a #570) no cuenta en ninguna caja', async () => {
    const { deudaId } = await trabajadorConDeuda()
    const antes = await cierreHoy()
    await testPrisma.abonoDeuda.create({ data: { deudaId, monto: 25_000, metodo: null } })
    const despues = await cierreHoy()
    expect(despues.abonosDeudaEfectivo).toBe(antes.abonosDeudaEfectivo)
    expect(despues.abonosDeudaOtrosMedios).toBe(antes.abonosDeudaOtrosMedios)
  })

  it('un abono mayor al saldo se rechaza y no cambia nada; el medio BONO no existe para abonos', async () => {
    const { deudaId } = await trabajadorConDeuda(40_000)
    expect((await abonar(deudaId, { monto: 40_001, metodo: 'EFECTIVO' })).status).toBe(400)
    expect((await abonar(deudaId, { monto: 1_000, metodo: 'BONO' })).status).toBe(400)
    expect(await pendiente(deudaId)).toBe(40_000)
  })

  it('CONTADOR no puede abonar', async () => {
    const { deudaId } = await trabajadorConDeuda()
    como('CONTADOR')
    expect([401, 403]).toContain((await abonar(deudaId, { monto: 1_000, metodo: 'EFECTIVO' })).status)
    expect(await pendiente(deudaId)).toBe(100_000)
  })

  it('con el día de hoy cerrado: el efectivo se rechaza (409) y la transferencia sí se registra; V20 detecta un cierre que no cuadra', async () => {
    const { deudaId } = await trabajadorConDeuda()
    const efectivoDelDia = Number((await cierreHoy()).abonosDeudaEfectivo)
    const cierre = await testPrisma.cierreDia.create({
      data: { fecha: startOfDayBogota(HOY), reporte: { _version: '2.3', abonosDeudaEfectivo: efectivoDelDia } },
    })
    const regla = REGLAS.find(r => r.id === 'V20')!
    const hallazgos = async () => (await testPrisma.$queryRaw<Array<{ ref: string }>>(regla.consulta(PARAMETROS_POR_DEFECTO))).map(h => h.ref)
    expect(await hallazgos()).not.toContain(cierre.id)

    const res = await abonar(deudaId, { monto: 10_000, metodo: 'EFECTIVO' })
    expect(res.status).toBe(409)
    expect(await pendiente(deudaId)).toBe(100_000)
    expect((await abonar(deudaId, { monto: 10_000, metodo: 'TRANSFERENCIA' })).status).toBe(201)

    // Un efectivo que apareciera después del cierre (p. ej. un cierre editado) descuadra y la regla lo señala.
    await testPrisma.abonoDeuda.create({ data: { deudaId, monto: 7_000, metodo: 'EFECTIVO' } })
    expect(await hallazgos()).toContain(cierre.id)
  })
})
