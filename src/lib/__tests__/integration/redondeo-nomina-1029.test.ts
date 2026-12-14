// @tests #1029 HU-06 parte 2 — sueldos y nóminas en efectivo se entregan redondeados a la centena con el MISMO saldo por
// trabajador que las comisiones (Postgres real, handlers REALES, datos sintéticos): Nómina › Pagar, Cierre › Sueldos que tocan,
// otros medios exactos, «por fuera de la caja» también redondea, 409 sin pagar, cliente anterior exacto, anulación y lecturas.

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
import { PUT as accionNomina } from '@/app/api/nomina/[id]/route'
import { GET as listarNominas } from '@/app/api/nomina/route'
import { GET as vistaPrevia } from '@/app/api/nomina/redondeo/route'
import { POST as pagarSueldo } from '@/app/api/nomina/sueldo/pagar/route'
import { leerRedondeoDelDia, saldoRedondeoTrabajadorCentavos } from '@/lib/redondeo-pago'
import { dayInBogota, startOfDayInBogota } from '@/lib/date-helpers'

const DIA = 86_400_000
const dia = (atras: number) => dayInBogota(new Date(Date.now() - atras * DIA))
const HOY = dia(0)
let adminId: string

const unico = () => `rn1029-${randomUUID()}`
const req = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => new NextRequest(`http://localhost${url}`, {
  method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const put = (id: string, body: Record<string, unknown>) => accionNomina(req('PUT', `/api/nomina/${id}`, body), { params: Promise.resolve({ id }) })
const saldo = async (t: string) => (await saldoRedondeoTrabajadorCentavos(testPrisma, t)) / 100
const gastosNomina = (trabajadorId: string) => testPrisma.gasto.findMany({ where: { categoria: 'NOMINA', trabajadorId } })

async function trabajador(salario = 345_250) {
  return (await testPrisma.trabajador.create({ data: { nombre: `Fijo ${unico()}`, rol: 'AYUDANTE', tipoPago: 'FIJO', salarioFijo: salario } })).id
}
async function nominaPendiente(trabajadorId: string, total = 345_250) {
  return testPrisma.nomina.create({
    data: { trabajadorId, fechaInicio: startOfDayInBogota(dia(8)), fechaFin: startOfDayInBogota(dia(8)), salario: total, total },
  })
}
/** Deja un saldo de redondeo con un pago de comisión anterior (saldo = −ajuste). */
async function saldoPrevio(trabajadorId: string, saldoPesos: number, createdAt = new Date(Date.now() - 60_000)) {
  await testPrisma.pagoComisionRepartidor.create({
    data: { trabajadorId, fecha: startOfDayInBogota(dia(9)), fechaPagoReal: startOfDayInBogota(dia(9)), monto: 1_000, ajusteRedondeo: -saldoPesos, metodo: 'EFECTIVO', offlineId: unico(), createdAt },
  })
}
type Previa = { neto: number; estimado: boolean; redondeo: { redondea: boolean; saldoAnterior: number; objetivo: number; entregado: number; ajuste: number; saldoQueda: number } }
const previa = async (query: string): Promise<Previa> => {
  const res = await vistaPrevia(req('GET', `/api/nomina/redondeo?${query}`))
  const cuerpo = await res.json()
  expect(res.status, JSON.stringify(cuerpo)).toBe(200)
  return cuerpo
}
/** Paga desde Nómina como la pantalla nueva: lee la vista previa y manda lo que mostró. */
async function pagarComoPantalla(nominaId: string, metodo = 'EFECTIVO', fueraDeCaja = false) {
  const v = await previa(`nominaId=${nominaId}&metodo=${metodo}`)
  const res = await put(nominaId, { action: 'PAGAR', metodo, fueraDeCaja, saldoEsperado: v.redondeo.saldoAnterior, entregadoEsperado: v.redondeo.entregado })
  return { res, cuerpo: await res.json(), v }
}

describe('#1029 HU-06 parte 2 — redondeo de sueldos y nómina (Postgres real)', () => {
  beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id })
  afterAll(disconnect)
  beforeEach(() => mockAuth.mockResolvedValue({ user: { id: adminId, role: 'ADMIN' }, expires: '2099-01-01T00:00:00.000Z' }))

  it('efectivo de la caja: entrega múltiplo de $100 con el saldo de la comisión, la nómina queda exacta y el egreso es lo entregado', async () => {
    const t = await trabajador()
    await saldoPrevio(t, 20)
    const n = await nominaPendiente(t)
    const r = await pagarComoPantalla(n.id)
    expect(r.v).toMatchObject({ neto: 345_250, redondeo: { redondea: true, saldoAnterior: 20, objetivo: 345_270, entregado: 345_300, ajuste: 50, saldoQueda: -30 } })
    expect(r.res.status, JSON.stringify(r.cuerpo)).toBe(200)
    const guardada = await testPrisma.nomina.findUniqueOrThrow({ where: { id: n.id } })
    expect(Number(guardada.total)).toBe(345_250)
    expect(Number(guardada.ajusteRedondeo)).toBe(50)
    expect(guardada.pagoRegistradoAt).toBeInstanceOf(Date)
    const g = await gastosNomina(t)
    expect(g.map((x) => Number(x.monto))).toEqual([345_300])
    expect(await saldo(t)).toBe(-30)
  })

  it('Nequi paga exacto con el saldo aplicado y deja el saldo en cero, sin egreso de caja', async () => {
    const t = await trabajador()
    await saldoPrevio(t, -30)
    const n = await nominaPendiente(t)
    const r = await pagarComoPantalla(n.id, 'NEQUI')
    expect(r.v.redondeo).toMatchObject({ redondea: false, entregado: 345_220, ajuste: -30, saldoQueda: 0 })
    expect(r.res.status).toBe(200)
    expect(Number((await testPrisma.nomina.findUniqueOrThrow({ where: { id: n.id } })).ajusteRedondeo)).toBe(-30)
    expect(await gastosNomina(t)).toHaveLength(0)
    expect(await saldo(t)).toBe(0)
  })

  it('efectivo por fuera de la caja también se redondea (decisión del PO), sin egreso de caja', async () => {
    const t = await trabajador()
    await saldoPrevio(t, 20)
    const n = await nominaPendiente(t)
    const r = await pagarComoPantalla(n.id, 'EFECTIVO', true)
    expect(r.v.redondeo).toMatchObject({ redondea: true, entregado: 345_300 })
    expect(r.res.status).toBe(200)
    expect(await gastosNomina(t)).toHaveLength(0)
    expect(await saldo(t)).toBe(-30)
  })

  it('si el saldo cambió mientras se miraba la pantalla responde 409 con las cifras vigentes y no paga nada', async () => {
    const t = await trabajador()
    const n = await nominaPendiente(t)
    const v = await previa(`nominaId=${n.id}&metodo=EFECTIVO`)
    await saldoPrevio(t, 40) // otro pago movió el saldo después de la vista previa
    const res = await put(n.id, { action: 'PAGAR', metodo: 'EFECTIVO', saldoEsperado: v.redondeo.saldoAnterior, entregadoEsperado: v.redondeo.entregado })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatchObject({ code: 'SALDO_REDONDEO_CAMBIO', impacto: { total: 345_250, saldo: 40, entregado: 345_300 } })
    const sigue = await testPrisma.nomina.findUniqueOrThrow({ where: { id: n.id } })
    expect(sigue.estado).toBe('PENDIENTE')
    expect(Number(sigue.ajusteRedondeo)).toBe(0)
    expect(await gastosNomina(t)).toHaveLength(0)
  })

  it('cliente anterior (sin cifras esperadas): paga exacto y no toca el saldo', async () => {
    const t = await trabajador()
    await saldoPrevio(t, 20)
    const n = await nominaPendiente(t)
    expect((await put(n.id, { action: 'PAGAR' })).status).toBe(200)
    expect((await gastosNomina(t)).map((x) => Number(x.monto))).toEqual([345_250])
    expect(Number((await testPrisma.nomina.findUniqueOrThrow({ where: { id: n.id } })).ajusteRedondeo)).toBe(0)
    expect(await saldo(t)).toBe(20)
  })

  it('anular una nómina redondeada devuelve a la caja lo entregado y el saldo vuelve a como estaba', async () => {
    const t = await trabajador()
    await saldoPrevio(t, 20)
    const n = await nominaPendiente(t)
    expect((await pagarComoPantalla(n.id)).res.status).toBe(200)
    expect(await saldo(t)).toBe(-30)
    expect((await put(n.id, { action: 'ANULAR' })).status).toBe(200)
    const rev = await testPrisma.gasto.findFirstOrThrow({ where: { descripcion: { startsWith: 'Reversión nómina anulada' }, responsable: { not: null }, monto: { lt: 0 }, createdAt: { gte: new Date(Date.now() - 60_000) } }, orderBy: { createdAt: 'desc' } })
    expect(Number(rev.monto)).toBe(-345_300)
    expect(await saldo(t)).toBe(20)
  })

  it('el saldo es uno solo: la comisión siguiente aplica lo que dejó la nómina, y la fila del cierre lo reconstruye en orden', async () => {
    const t = await trabajador()
    const diaComision = startOfDayInBogota(dia(9))
    await saldoPrevio(t, 20, new Date(Date.now() - 120_000)) // comisión (saldo +20)
    const n = await nominaPendiente(t)
    expect((await pagarComoPantalla(n.id)).res.status).toBe(200) // nómina después: ajuste +50 → saldo −30
    expect(await saldo(t)).toBe(-30)
    const r = (await leerRedondeoDelDia(testPrisma, [t], diaComision, 'REPARTO')).get(t)
    // Tras la comisión el saldo era +20 (no el vigente −30): la nómina posterior se descuenta al reconstruir.
    expect(r).toMatchObject({ saldoActual: -30, ultimo: { antes: 0, despues: 20 } })
  })

  it('la lista de Nómina trae, por nómina pagada, lo entregado y el saldo antes y después', async () => {
    const t = await trabajador()
    await saldoPrevio(t, 20)
    const n = await nominaPendiente(t)
    expect((await pagarComoPantalla(n.id)).res.status).toBe(200)
    const lista = await (await listarNominas(req('GET', '/api/nomina'))).json()
    const nominas = lista.nominas as { id: string; redondeo?: unknown }[]
    expect(nominas.find((x) => x.id === n.id)?.redondeo).toEqual({ entregado: 345_300, antes: 20, despues: -30 })
  })

  describe('desde Cierre › Sueldos que tocan', () => {
    const FECHA_TOCA = dia(3)
    async function conSueldoQueToca(salario = 345_250) {
      const diaSemana = new Date(`${FECHA_TOCA}T12:00:00-05:00`).getUTCDay()
      return (await testPrisma.trabajador.create({
        data: { nombre: `Cierre ${unico()}`, rol: 'AYUDANTE', tipoPago: 'FIJO', salarioFijo: salario, frecuenciaPago: 'SEMANAL', diasPago: [diaSemana] },
      })).id
    }
    const pagar = (trabajadorId: string, extra: Record<string, unknown>) =>
      pagarSueldo(req('POST', '/api/nomina/sueldo/pagar', { trabajadorId, fecha: FECHA_TOCA, metodo: 'EFECTIVO', fechaPago: HOY, ...extra }))

    it('vista previa por fecha (sin nómina aún: estimado con el sueldo) y pago con lo mostrado', async () => {
      const t = await conSueldoQueToca()
      await saldoPrevio(t, 20)
      const v = await previa(`trabajadorId=${t}&fecha=${FECHA_TOCA}&metodo=EFECTIVO`)
      expect(v).toMatchObject({ neto: 345_250, estimado: true, redondeo: { entregado: 345_300 } })
      const res = await pagar(t, { saldoEsperado: v.redondeo.saldoAnterior, entregadoEsperado: v.redondeo.entregado })
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
      expect(await res.json()).toMatchObject({ entregado: 345_300, saldoRedondeo: -30 })
      expect((await gastosNomina(t)).map((x) => Number(x.monto))).toEqual([345_300])
    })

    it('si lo esperado no coincide: 409 con cifras vigentes, nada pagado; con las cifras nuevas paga la misma nómina', async () => {
      const t = await conSueldoQueToca()
      const res = await pagar(t, { saldoEsperado: 0, entregadoEsperado: 345_200 })
      expect(res.status).toBe(409)
      const err = (await res.json()).error
      expect(err).toMatchObject({ code: 'SALDO_REDONDEO_CAMBIO', impacto: { total: 345_250, saldo: 0, entregado: 345_300 } })
      expect(await gastosNomina(t)).toHaveLength(0)
      expect(await testPrisma.nomina.count({ where: { trabajadorId: t, estado: 'PAGADA' } })).toBe(0)
      // La vista previa ya ve la nómina pendiente que quedó creada: deja de ser estimado.
      const v = await previa(`trabajadorId=${t}&fecha=${FECHA_TOCA}&metodo=EFECTIVO`)
      expect(v).toMatchObject({ neto: 345_250, estimado: false })
      const otra = await pagar(t, { saldoEsperado: err.impacto.saldo, entregadoEsperado: err.impacto.entregado })
      expect(otra.status, JSON.stringify(await otra.clone().json())).toBe(201)
      expect(await testPrisma.nomina.count({ where: { trabajadorId: t } })).toBe(1)
      expect((await gastosNomina(t)).map((x) => Number(x.monto))).toEqual([345_300])
    })
  })
})
