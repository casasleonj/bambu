// @tests #569 — descuento automático de deudas del trabajador al pagar la comisión diaria (Postgres real, handlers REALES):
// autorización por trabajador, plan en días, bruto/descuento/neto, caja, reintentos, 409 por pantalla vieja, abonos simultáneos y V16.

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
import { GET as comisionDelDia } from '@/app/api/nomina/dia/route'
import { GET as vistaPrevia } from '@/app/api/nomina/dia/descuento/route'
import { POST as pagarComision } from '@/app/api/nomina/dia/pagar/route'
import { POST as registrarAutorizacion, DELETE as revocarAutorizacion, GET as verAutorizacion } from '@/app/api/trabajadores/[id]/autorizacion-descuento/route'
import { POST as abonarDeuda } from '@/app/api/deudas/[id]/abonar/route'
import { POST as crearDeuda } from '@/app/api/deudas/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { todayStringBogota } from '@/lib/dates'
import { comisionPagadaEnCaja } from '@/lib/comision-pagada'
import { startOfDayBogota } from '@/lib/dates'
import { verificarIntegridad } from '@/lib/integridad/verificar'
import { REGLAS } from '@/lib/integridad/reglas'

const TARIFA = 400
const HOY = todayStringBogota()
let adminId: string
let clienteId: string

const unico = () => `d569-${randomUUID()}`
const como = (role: string) => mockAuth.mockResolvedValue({ user: { id: adminId, role }, expires: '2099-01-01T00:00:00.000Z' })
const req = (url: string, body?: unknown, method = 'POST') => new NextRequest(`http://localhost${url}`, {
  method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

async function repartidor(nombre: string) {
  return (await testPrisma.trabajador.create({ data: { nombre, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION', comRepartAgua: TARIFA, comRepartHielo: TARIFA } })).id
}
/** Comisión de `agua * 400` pesos hoy. */
async function entrega(repartidorId: string, agua: number) {
  const { pedido } = await crearPedidoUseCase.execute({
    clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', items: [{ producto: 'PACA_AGUA', cantidad: agua }],
    pagos: [], createdById: adminId, createdByRole: 'ADMIN', offlineId: unico(),
  })
  await testPrisma.pedido.update({ where: { id: pedido.id }, data: { estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', cPacaAguaEnt: agua, entregadoAt: new Date(), entregadoPorId: repartidorId } })
}
const autorizar = (trabajadorId: string, porcentaje: number, referencia = 'Carta firmada F-0001') =>
  registrarAutorizacion(req(`/api/trabajadores/${trabajadorId}/autorizacion-descuento`, { porcentaje, referencia }), ctx(trabajadorId))
const deuda = (trabajadorId: string, monto: number, plazoDias?: number) => crearDeuda(req('/api/deudas', { trabajadorId, tipo: 'PRESTAMO', monto, descripcion: 'Préstamo de prueba', ...(plazoDias ? { plazoDias } : {}) }))
const pagar = (trabajadorId: string, extra: Record<string, unknown> = {}) =>
  pagarComision(req('/api/nomina/dia/pagar', { fechaPagoReal: HOY, trabajadorId, fecha: HOY, offlineId: unico() + '-x', ...extra }))
const previaDe = async (t: string, bruto: number) => (await (await vistaPrevia(req(`/api/nomina/dia/descuento?trabajadorId=${t}&bruto=${bruto}`, undefined, 'GET'))).json())
const pendiente = async (id: string) => Number((await testPrisma.deudaTrabajador.findUniqueOrThrow({ where: { id } })).montoPendiente)

describe('#569 — descuento de deudas al pagar la comisión (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await testPrisma.cliente.create({
      data: { nombre: 'Cliente Descuento', telefono: '3001230569', direccion: 'Calle 5 # 6-7', barrio: 'Centro', limitePedidosFiados: 20, activo: true },
    })).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(() => como('ADMIN'))

  it('con autorización 40 %: bruto 80.000, descuento 32.000, neto 48.000; la caja solo ve el neto; el descuento deja rastro por pago', async () => {
    const t = await repartidor('Con Autorización'); await entrega(t, 200)
    expect((await autorizar(t, 40)).status).toBe(201)
    const d = (await (await deuda(t, 50_000)).json()).deuda
    expect((await testPrisma.deudaTrabajador.findUniqueOrThrow({ where: { id: d.id } })).plazoDias).toBe(1)

    const previa = await previaDe(t, 80_000)
    expect(previa).toMatchObject({ descuento: 32_000, neto: 48_000, sinAutorizacionConDeuda: false })

    const res = await pagar(t, { montoEsperado: 80_000, descuentoEsperado: 32_000 })
    expect(res.status).toBe(201)
    const pago = (await testPrisma.pagoComisionRepartidor.findMany({ where: { trabajadorId: t } }))[0]
    expect(Number(pago.monto)).toBe(80_000)
    expect(Number(pago.descuentoDeuda)).toBe(32_000)
    expect(await pendiente(d.id)).toBe(18_000)
    const dd = await testPrisma.deduccionDeuda.findMany({ where: { deudaId: d.id } })
    expect(dd).toHaveLength(1)
    expect(dd[0]).toMatchObject({ pagoComisionId: pago.id, nominaId: null })
    expect(Number(dd[0].monto)).toBe(32_000)
    // La comisión del día quedó liquidada (bruto): no reaparece como pendiente.
    const despues = (await (await comisionDelDia(req(`/api/nomina/dia?fecha=${HOY}`, undefined, 'GET'))).json()).repartidores.find((r: { trabajadorId: string }) => r.trabajadorId === t)
    expect(despues.pendiente).toBe(0)
    // Caja: efectivo = neto, no bruto.
    const caja = await comisionPagadaEnCaja(testPrisma, startOfDayBogota(HOY), new Date(startOfDayBogota(HOY).getTime() + 86_400_000))
    expect(caja).toBe(48_000)
  })

  it('reintento con la misma clave: no duplica pago ni descuento', async () => {
    const t = await repartidor('Reintento'); await entrega(t, 100); await autorizar(t, 50)
    const d = (await (await deuda(t, 30_000)).json()).deuda
    const offlineId = unico() + '-r'
    expect((await pagar(t, { offlineId })).status).toBe(201)
    expect((await pagar(t, { offlineId })).status).toBe(200)
    expect(await testPrisma.deduccionDeuda.count({ where: { deudaId: d.id } })).toBe(1)
    expect(await pendiente(d.id)).toBe(30_000 - 20_000)
  })

  it('sin autorización: se paga completo y el aviso sale en la vista previa', async () => {
    const t = await repartidor('Sin Autorización'); await entrega(t, 100)
    const d = (await (await deuda(t, 20_000)).json()).deuda
    const previa = await previaDe(t, 40_000)
    expect(previa).toMatchObject({ descuento: 0, neto: 40_000, sinAutorizacionConDeuda: true })
    expect((await pagar(t)).status).toBe(201)
    expect(await pendiente(d.id)).toBe(20_000)
    expect(Number((await testPrisma.pagoComisionRepartidor.findFirstOrThrow({ where: { trabajadorId: t } })).descuentoDeuda)).toBe(0)
  })

  it('pantalla desactualizada: si el descuento esperado no coincide responde 409 y no paga nada', async () => {
    const t = await repartidor('Pantalla Vieja'); await entrega(t, 100); await autorizar(t, 40)
    const d = (await (await deuda(t, 100_000)).json()).deuda
    const res = await pagar(t, { descuentoEsperado: 1 })
    expect(res.status).toBe(409)
    expect((await res.json()).code ?? '').toBeDefined()
    expect(await testPrisma.pagoComisionRepartidor.count({ where: { trabajadorId: t } })).toBe(0)
    expect(await pendiente(d.id)).toBe(100_000)
  })

  it('plan de 3 días: solo se cobra la cuota exigible hoy, y la autorización revocada deja el descuento en 0', async () => {
    const t = await repartidor('Plan Tres Días'); await entrega(t, 500); await autorizar(t, 50)
    const d = (await (await deuda(t, 50_000, 3)).json()).deuda
    const previa = await previaDe(t, 200_000)
    expect(previa.descuento).toBe(16_667) // primera cuota; las otras aún no se devengan
    expect((await revocarAutorizacion(req('/x', undefined, 'DELETE'), ctx(t))).status).toBe(200)
    const sin = await previaDe(t, 200_000)
    expect(sin).toMatchObject({ descuento: 0, sinAutorizacionConDeuda: true })
    expect(await pendiente(d.id)).toBe(50_000)
    const hist = (await (await verAutorizacion(req('/x', undefined, 'GET'), ctx(t))).json())
    expect(hist.vigente).toBeNull()
    expect(hist.historial).toHaveLength(1)
  })

  it('autorización: solo ADMIN/ASISTENTE; referencia obligatoria; reemplaza la vigente y conserva el historial', async () => {
    const t = await repartidor('Autorización Roles')
    como('REPARTIDOR')
    expect((await autorizar(t, 40)).status).toBe(403)
    como('ASISTENTE')
    expect((await autorizar(t, 40, 'abc')).status).toBe(400)
    expect((await autorizar(t, 35)).status).toBe(400)
    expect((await autorizar(t, 30)).status).toBe(201)
    expect((await autorizar(t, 50, 'Nueva carta F-0002')).status).toBe(201)
    const h = (await (await verAutorizacion(req('/x', undefined, 'GET'), ctx(t))).json())
    expect(h.vigente.porcentaje).toBe(50)
    expect(h.historial).toHaveLength(2)
    expect(await testPrisma.autorizacionDescuentoDeuda.count({ where: { trabajadorId: t, revocadaAt: null } })).toBe(1)
  })

  it('abono y pago simultáneos: la deuda nunca queda negativa y el verificador V16 cuadra', async () => {
    const t = await repartidor('Abono Simultáneo'); await entrega(t, 100); await autorizar(t, 50)
    const d = (await (await deuda(t, 20_000)).json()).deuda
    const [a, p] = await Promise.all([
      abonarDeuda(req(`/api/deudas/${d.id}/abonar`, { monto: 15_000 }), ctx(d.id)),
      pagar(t),
    ])
    expect([a.status, p.status].every((s) => s < 500)).toBe(true)
    expect(await pendiente(d.id)).toBeGreaterThanOrEqual(0)
    const v16 = await verificarIntegridad(testPrisma, { reglas: REGLAS.filter((r) => r.id === 'V16') })
    expect(JSON.stringify(v16)).not.toMatch(/"caso":"cierre"/)
  })
})
