// @tests #1029 HU-06 — el efectivo de la comisión se entrega redondeado a la centena y la diferencia pasa al siguiente pago
// (Postgres real, handlers REALES): saldo por trabajador, secuencia, deudas antes del redondeo, otros medios, 409, reintentos y caja.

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
import { GET as vistaPrevia } from '@/app/api/nomina/dia/descuento/route'
import { POST as pagarComision } from '@/app/api/nomina/dia/pagar/route'
import { POST as registrarAutorizacion } from '@/app/api/trabajadores/[id]/autorizacion-descuento/route'
import { POST as crearDeuda } from '@/app/api/deudas/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { startOfDayBogota, todayStringBogota } from '@/lib/dates'
import { comisionesDelCierre, leerPagosComisionCaja } from '@/lib/comision-pagada'
import { saldoRedondeoTrabajadorCentavos } from '@/lib/redondeo-pago'

// Tarifa que no es múltiplo de $100: una paca = $1.010 de comisión.
const TARIFA = 1010
const HOY = todayStringBogota()
const DIA = startOfDayBogota(HOY)
const MANANA = new Date(DIA.getTime() + 86_400_000)
let adminId: string
let clienteId: string

const unico = () => `r1029-${randomUUID()}`
const req = (url: string, body?: unknown, method = 'POST') => new NextRequest(`http://localhost${url}`, {
  method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
async function repartidor(nombre: string) {
  return (await testPrisma.trabajador.create({ data: { nombre, rol: 'REPARTIDOR', usaMoto: true, tipoPago: 'COMISION', comRepartAgua: TARIFA, comRepartHielo: TARIFA } })).id
}
async function entrega(repartidorId: string, agua: number) {
  const { pedido } = await crearPedidoUseCase.execute({
    clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', items: [{ producto: 'PACA_AGUA', cantidad: agua }],
    pagos: [], createdById: adminId, createdByRole: 'ADMIN', offlineId: unico(),
  })
  await testPrisma.pedido.update({ where: { id: pedido.id }, data: { estadoEntrega: 'ENTREGADO', estado: 'ENTREGADO', cPacaAguaEnt: agua, entregadoAt: new Date(), entregadoPorId: repartidorId } })
}
type Previa = { descuento: number; neto: number; redondeo: { saldoAnterior: number; objetivo: number; entregado: number; ajuste: number; saldoQueda: number; redondea: boolean } }
const previa = async (t: string, bruto: number, metodo = 'EFECTIVO'): Promise<Previa> =>
  (await (await vistaPrevia(req(`/api/nomina/dia/descuento?trabajadorId=${t}&bruto=${bruto}&metodo=${metodo}`, undefined, 'GET'))).json())
/** Paga como la pantalla nueva: lee la vista previa y manda lo que mostró. */
async function pagarComoPantalla(t: string, bruto: number, metodo = 'EFECTIVO', offlineId = unico()) {
  const v = await previa(t, bruto, metodo)
  const res = await pagarComision(req('/api/nomina/dia/pagar', { trabajadorId: t, fecha: HOY, fechaPagoReal: HOY, offlineId, metodo,
    montoEsperado: bruto, descuentoEsperado: v.descuento, saldoEsperado: v.redondeo.saldoAnterior, entregadoEsperado: v.redondeo.entregado }))
  return { res, cuerpo: await res.json(), v, offlineId }
}
const saldo = async (t: string) => (await saldoRedondeoTrabajadorCentavos(testPrisma, t)) / 100

describe('#1029 HU-06 — redondeo del pago de comisión (Postgres real)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await testPrisma.cliente.create({
      data: { nombre: 'Cliente Redondeo', telefono: '3001231029', direccion: 'Calle 10 # 29-1', barrio: 'Centro', limitePedidosFiados: 20, activo: true },
    })).id
  })
  afterAll(async () => { await disconnect() })
  beforeEach(() => mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' }))

  it('secuencia en efectivo: cada entrega es múltiplo de $100, el saldo pasa al siguiente pago y nunca se pierde un peso', async () => {
    const t = await repartidor('Secuencia Redondeo')
    await entrega(t, 1)
    const a = await pagarComoPantalla(t, 1010)
    expect(a.res.status).toBe(201)
    expect(a.cuerpo.pago).toMatchObject({ monto: 1010, entregado: 1000, ajusteRedondeo: -10 })
    expect(a.cuerpo.saldoRedondeo).toBe(10)
    expect(await saldo(t)).toBe(10)

    await entrega(t, 1)
    const b = await pagarComoPantalla(t, 1010)
    expect(b.v.redondeo).toMatchObject({ saldoAnterior: 10, objetivo: 1020, entregado: 1000, saldoQueda: 20 })
    expect(b.cuerpo.pago).toMatchObject({ entregado: 1000, ajusteRedondeo: -10 })

    await entrega(t, 3)
    const c = await pagarComoPantalla(t, 3030)
    // 3.030 + 20 = 3.050 → la mitad sube: se entregan 3.100 y él queda debiendo 50.
    expect(c.cuerpo.pago).toMatchObject({ entregado: 3100, ajusteRedondeo: 70 })
    expect(await saldo(t)).toBe(-50)

    // La caja del día resta lo ENTREGADO en efectivo; la comisión queda registrada exacta.
    const caja = await leerPagosComisionCaja(testPrisma, DIA, MANANA)
    const deEl = caja.pagos.filter((p) => p.trabajadorId === t)
    expect(deEl.reduce((s, p) => s + (p.entregado ?? 0), 0)).toBe(5100)
    expect(deEl.reduce((s, p) => s + p.monto, 0)).toBe(5050)
    expect(5100 + (await saldo(t))).toBe(5050)

    // Nequi paga exacto con el saldo aplicado: 1.010 − 50 = 960 y el saldo queda en cero; no sale de la caja.
    await entrega(t, 1)
    const d = await pagarComoPantalla(t, 1010, 'NEQUI')
    expect(d.v.redondeo).toMatchObject({ redondea: false, entregado: 960, saldoQueda: 0 })
    expect(d.cuerpo.pago).toMatchObject({ entregado: 960, ajusteRedondeo: -50, metodo: 'NEQUI' })
    expect(await saldo(t)).toBe(0)
    const caja2 = await leerPagosComisionCaja(testPrisma, DIA, MANANA)
    expect(caja2.efectivo - caja.efectivo).toBe(0)

    // Las filas del cierre traen lo entregado del día y el efecto del último pago.
    const cierre = await comisionesDelCierre(testPrisma, HOY, DIA, MANANA)
    const fila = cierre.repartidores.find((r) => r.trabajadorId === t)
    expect(fila?.redondeo).toEqual({ saldoActual: 0, entregado: 6060, ultimo: { antes: -50, despues: 0 } })
  })

  it('las deudas se descuentan antes de redondear', async () => {
    const t = await repartidor('Con Deuda Redondeo')
    await entrega(t, 2) // 2.020
    expect((await registrarAutorizacion(req(`/api/trabajadores/${t}/autorizacion-descuento`, { porcentaje: 40, referencia: 'Carta F-1029' }), { params: Promise.resolve({ id: t }) })).status).toBe(201)
    expect((await crearDeuda(req('/api/deudas', { trabajadorId: t, tipo: 'PRESTAMO', monto: 50_000, descripcion: 'Préstamo de prueba' }))).status).toBe(201)
    const r = await pagarComoPantalla(t, 2020)
    // 40 % de 2.020 = 808 a deudas; neto 1.212 → se entregan 1.200 y quedan 12 a su favor.
    expect(r.v).toMatchObject({ descuento: 808, neto: 1212 })
    expect(r.cuerpo.pago).toMatchObject({ monto: 2020, descuentoDeuda: 808, entregado: 1200, ajusteRedondeo: -12 })
    expect(await saldo(t)).toBe(12)
  })

  it('si el saldo cambió mientras se miraba la pantalla responde 409 y no paga nada', async () => {
    const t = await repartidor('Saldo Cambiado')
    await entrega(t, 1)
    const v = await previa(t, 1010)
    const res = await pagarComision(req('/api/nomina/dia/pagar', { trabajadorId: t, fecha: HOY, fechaPagoReal: HOY, offlineId: unico(),
      montoEsperado: 1010, descuentoEsperado: 0, saldoEsperado: 40, entregadoEsperado: v.redondeo.entregado }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatchObject({ code: 'SALDO_REDONDEO_CAMBIO', impacto: { saldo: 0, entregado: 1000 } })
    expect(await testPrisma.pagoComisionRepartidor.count({ where: { trabajadorId: t } })).toBe(0)
  })

  it('el reintento con la misma clave devuelve el mismo pago y no mueve el saldo otra vez', async () => {
    const t = await repartidor('Reintento Redondeo')
    await entrega(t, 1)
    const primero = await pagarComoPantalla(t, 1010)
    expect(primero.res.status).toBe(201)
    const otra = await pagarComision(req('/api/nomina/dia/pagar', { trabajadorId: t, fecha: HOY, fechaPagoReal: HOY, offlineId: primero.offlineId, metodo: 'EFECTIVO',
      montoEsperado: 1010, descuentoEsperado: 0, saldoEsperado: 0, entregadoEsperado: 1000 }))
    expect(otra.status).toBe(200)
    expect((await otra.json())).toMatchObject({ deduped: true, saldoRedondeo: 10, pago: { entregado: 1000 } })
    expect(await testPrisma.pagoComisionRepartidor.count({ where: { trabajadorId: t } })).toBe(1)
    expect(await saldo(t)).toBe(10)
    // La misma clave con otra entrega es otro pago: se rechaza.
    const distinta = await pagarComision(req('/api/nomina/dia/pagar', { trabajadorId: t, fecha: HOY, fechaPagoReal: HOY, offlineId: primero.offlineId, metodo: 'EFECTIVO',
      montoEsperado: 1010, saldoEsperado: 0, entregadoEsperado: 1100 }))
    expect(distinta.status).toBe(409)
  })

  it('un cliente anterior (sin saldo ni entrega esperados) paga exacto y no toca el saldo', async () => {
    const t = await repartidor('Cliente Anterior')
    await entrega(t, 1)
    const res = await pagarComision(req('/api/nomina/dia/pagar', { trabajadorId: t, fecha: HOY, fechaPagoReal: HOY, offlineId: unico(), montoEsperado: 1010 }))
    expect(res.status).toBe(201)
    expect((await res.json()).pago).toMatchObject({ entregado: 1010, ajusteRedondeo: 0 })
    expect(await saldo(t)).toBe(0)
  })

  it('saldo y entrega esperados van juntos', async () => {
    const t = await repartidor('Campos Juntos')
    await entrega(t, 1)
    const res = await pagarComision(req('/api/nomina/dia/pagar', { trabajadorId: t, fecha: HOY, fechaPagoReal: HOY, offlineId: unico(), montoEsperado: 1010, saldoEsperado: 0 }))
    expect(res.status).toBe(400)
  })

  it('la base rechaza un ajuste fuera de ±$100', async () => {
    const t = await repartidor('Ajuste Imposible')
    await expect(testPrisma.pagoComisionRepartidor.create({ data: { trabajadorId: t, fecha: DIA, monto: 1000, ajusteRedondeo: 150, offlineId: unico() } })).rejects.toThrow()
  })
})
