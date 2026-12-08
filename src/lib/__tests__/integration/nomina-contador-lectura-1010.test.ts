// @tests #1010 — autorización real, PostgreSQL sintético; no se simula requireRole.
import { randomUUID } from 'crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const auth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => auth() }))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))

import { disconnect, getAdminUser, resetAndSeed, testPrisma as db } from './setup'
import { GET as listar, POST as crear } from '@/app/api/nomina/route'
import { PUT as accion } from '@/app/api/nomina/[id]/route'
import { POST as sueldo } from '@/app/api/nomina/sueldo/pagar/route'
import { POST as comision } from '@/app/api/nomina/dia/pagar/route'
import { GET as historial } from '@/app/api/nomina/comisiones/route'
import { startOfDayBogota, todayStringBogota } from '@/lib/dates'

const hoy = todayStringBogota()
let adminId: string
let contadorId: string
let trabajadorId: string
let pendienteId: string
let pagadaId: string
const req = (path: string, body: unknown, method = 'POST') => new NextRequest(`http://localhost${path}`, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const put = (id: string, body: unknown) => accion(req(`/api/nomina/${id}`, body, 'PUT'), { params: Promise.resolve({ id }) })
const como = (role: string, id = contadorId) => auth.mockResolvedValue({ user: { id, role }, expires: '2099-01-01T00:00:00Z' })
const periodo = () => ({ trabajadorId, fechaInicio: hoy, fechaFin: hoy })

// Se comparan filas y valores completos, no únicamente conteos de egresos.
async function estadoFinanciero() {
  const orderBy = { id: 'asc' as const }
  return JSON.stringify(await Promise.all([
    db.nomina.findMany({ orderBy }), db.gasto.findMany({ orderBy }),
    db.deudaTrabajador.findMany({ orderBy }), db.deduccionDeuda.findMany({ orderBy }),
    db.descuentoRepartidor.findMany({ orderBy }), db.pagoComisionRepartidor.findMany({ orderBy }),
    db.pagoComisionEvidencia.findMany({ orderBy: { pagoId: 'asc' } }),
    db.pagoComisionFechaCorreccion.findMany({ orderBy }), db.cierreDia.findMany({ orderBy }),
    db.autorizacionDescuentoDeuda.findMany({ orderBy }),
  ]))
}

describe('#1010 — Contador consulta liquidaciones; solo ADMIN las modifica', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    contadorId = (await db.user.findFirstOrThrow({ where: { rol: 'CONTADOR' } })).id
    const t = await db.trabajador.create({ data: { nombre: 'Sueldo sintético', rol: 'SELLADOR', tipoPago: 'FIJO',
      salarioFijo: 100000, frecuenciaPago: 'FECHAS', diasPago: [Number(hoy.slice(8, 10))], frecuenciaDesde: startOfDayBogota(hoy) } })
    trabajadorId = t.id
    const deuda = await db.deudaTrabajador.create({ data: { trabajadorId, tipo: 'PRESTAMO', descripcion: 'Prueba sintética', montoOriginal: 10000, montoPendiente: 5000 } })
    pendienteId = (await db.nomina.create({ data: { trabajadorId, fechaInicio: startOfDayBogota('2026-10-01'), fechaFin: startOfDayBogota('2026-10-02'), total: 95000,
      descuentoDeudas: 5000, deduccionesDeudas: { create: { deudaId: deuda.id, monto: 5000 } } } })).id
    pagadaId = (await db.nomina.create({ data: { trabajadorId, fechaInicio: startOfDayBogota('2026-09-01'), fechaFin: startOfDayBogota('2026-09-02'), total: 90000, estado: 'PAGADA', metodoPago: 'NEQUI' } })).id
  })
  beforeEach(() => como('CONTADOR'))
  afterAll(disconnect)

  it('Contador consulta liquidaciones e historial sin cambiar movimientos, deudas ni cierres', async () => {
    const antes = await estadoFinanciero()
    const res = await listar(new NextRequest('http://localhost/api/nomina'))
    expect(res.status).toBe(200)
    expect((await res.json()).nominas.map((n: { id: string }) => n.id)).toContain(pagadaId)
    expect((await historial(new NextRequest(`http://localhost/api/nomina/comisiones?desde=${hoy}&hasta=${hoy}`))).status).toBe(200)
    expect(await estadoFinanciero()).toBe(antes)
  })

  it('rechaza AUTO, MANUAL, pagar, anular pendiente/pagada y sueldo de Cierre, incluidos reintentos', async () => {
    const antes = await estadoFinanciero()
    const operaciones = [
      () => crear(req('/api/nomina', { ...periodo(), tipoCalculo: 'AUTO' })),
      () => crear(req('/api/nomina', { ...periodo(), tipoCalculo: 'MANUAL', total: 100000 })),
      () => put(pendienteId, { action: 'PAGAR', metodo: 'EFECTIVO' }),
      () => put(pendienteId, { action: 'ANULAR' }),
      () => put(pagadaId, { action: 'ANULAR' }),
      () => sueldo(req('/api/nomina/sueldo/pagar', { trabajadorId, fecha: hoy, fechaPago: hoy, metodo: 'EFECTIVO' })),
    ]
    for (const ejecutar of operaciones) {
      expect((await ejecutar()).status).toBe(403)
      expect((await ejecutar()).status).toBe(403)
      expect(await estadoFinanciero()).toBe(antes)
    }
  })

  it.each(['ASISTENTE', 'REPARTIDOR', 'SELLADOR', 'DESCONOCIDO', ''])('no habilita escrituras al rol %s aunque el cuerpo declare ADMIN', async role => {
    como(role)
    const antes = await estadoFinanciero()
    expect((await crear(req('/api/nomina', { ...periodo(), total: 100000, role: 'ADMIN' }))).status).toBe(403)
    expect((await put(pendienteId, { action: 'PAGAR', role: 'ADMIN' })).status).toBe(403)
    expect((await sueldo(req('/api/nomina/sueldo/pagar', { trabajadorId, fecha: hoy, role: 'ADMIN' }))).status).toBe(403)
    expect(await estadoFinanciero()).toBe(antes)
  })

  it('autentica y autoriza antes de leer JSON o resolver el ID: anónimo 401, Contador 403', async () => {
    const antes = await estadoFinanciero()
    for (const autenticado of [false, true]) {
      if (autenticado) como('CONTADOR')
      else auth.mockResolvedValue(null)
      const malformed = (path: string, method = 'POST') => new NextRequest(`http://localhost${path}`, { method, body: '{' })
      const status = autenticado ? 403 : 401
      expect((await crear(malformed('/api/nomina'))).status).toBe(status)
      expect((await accion(malformed('/api/nomina/inexistente', 'PUT'), { params: Promise.resolve({ id: 'inexistente' }) })).status).toBe(status)
      expect((await sueldo(malformed('/api/nomina/sueldo/pagar'))).status).toBe(status)
    }
    expect(await estadoFinanciero()).toBe(antes)
  })

  it('ADMIN conserva crear, pagar una sola vez y anular; Contador no puede repetir una intención antigua', async () => {
    como('ADMIN', adminId)
    const t = await db.trabajador.create({ data: { nombre: 'Ciclo sintético', rol: 'SELLADOR', tipoPago: 'FIJO', salarioFijo: 100000 } })
    expect((await crear(req('/api/nomina', { trabajadorId: t.id, fechaInicio: hoy, fechaFin: hoy, tipoCalculo: 'AUTO' }))).status).toBe(200)
    const n = await db.nomina.findFirstOrThrow({ where: { trabajadorId: t.id } })
    expect(Number(n.total)).toBe(100000)
    expect((await put(n.id, { action: 'PAGAR', metodo: 'EFECTIVO' })).status).toBe(200)
    const antes = await estadoFinanciero()
    como('CONTADOR')
    expect((await put(n.id, { action: 'ANULAR' })).status).toBe(403)
    expect(await estadoFinanciero()).toBe(antes)
    como('ADMIN', adminId)
    expect((await put(n.id, { action: 'PAGAR', metodo: 'EFECTIVO' })).status).toBe(409)
    expect(await db.gasto.count({ where: { trabajadorId: t.id, categoria: 'NOMINA' } })).toBe(1)
    expect((await put(n.id, { action: 'ANULAR' })).status).toBe(200)
    expect((await db.nomina.findUniqueOrThrow({ where: { id: n.id } })).estado).toBe('ANULADA')
    // La reversión vigente se registra como OTRO y no lleva trabajadorId.
    // Se conserva el egreso original y se comprueba también su contrapartida.
    const gastos = await db.gasto.findMany({ where: { OR: [
      { trabajadorId: t.id, categoria: 'NOMINA' },
      { descripcion: { startsWith: `Reversión nómina anulada - ${t.nombre} (` } },
    ] } })
    expect(gastos).toHaveLength(2)
    expect(gastos.map(g => Number(g.monto)).sort((a, b) => a - b)).toEqual([-100000, 100000])
    expect(gastos.reduce((s, g) => s + Number(g.monto), 0)).toBe(0)
  })

  it('ADMIN paga el sueldo desde Cierre sin duplicarlo ni dejar liquidación huérfana', async () => {
    como('ADMIN', adminId)
    const datos = { trabajadorId, fecha: hoy, fechaPago: hoy, metodo: 'NEQUI' }
    expect((await sueldo(req('/api/nomina/sueldo/pagar', datos))).status).toBe(201)
    expect((await sueldo(req('/api/nomina/sueldo/pagar', datos))).status).toBe(409)
    const nominas = await db.nomina.findMany({ where: { trabajadorId, fechaInicio: startOfDayBogota(hoy) } })
    expect(nominas).toHaveLength(1)
    expect(nominas[0]).toMatchObject({ estado: 'PAGADA', metodoPago: 'NEQUI', createdById: adminId })
    expect(await db.gasto.count({ where: { trabajadorId, categoria: 'NOMINA' } })).toBe(0)
  })

  it('Contador conserva comisiones diarias de producción, evidencia, reintento e historial', async () => {
    const t = await db.trabajador.create({ data: { nombre: 'Producción sintética', rol: 'SELLADOR', tipoPago: 'COMISION' } })
    await db.produccion.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(hoy), turno: 'JORNADA', comSellTotal: 1234.56,
      items: { create: { producto: 'PACA_AGUA', producido: 3, comSellador: 1234.56 } } } })
    const body = { trabajadorId: t.id, fecha: hoy, fechaPagoReal: hoy, concepto: 'PRODUCCION', metodo: 'DAVIPLATA', offlineId: randomUUID(), montoEsperado: 1234.56 }
    expect((await comision(req('/api/nomina/dia/pagar', body))).status).toBe(201)
    expect((await comision(req('/api/nomina/dia/pagar', body))).status).toBe(200)
    const pagos = await db.pagoComisionRepartidor.findMany({ where: { trabajadorId: t.id } })
    expect(pagos).toHaveLength(1)
    expect(Number(pagos[0].monto)).toBe(1234.56)
    expect(await db.pagoComisionEvidencia.count({ where: { pagoId: pagos[0].id } })).toBe(1)
    expect(await db.nomina.count({ where: { trabajadorId: t.id } })).toBe(0)
    expect(await db.gasto.count({ where: { trabajadorId: t.id } })).toBe(0)
    const res = await historial(new NextRequest(`http://localhost/api/nomina/comisiones?desde=${hoy}&hasta=${hoy}&trabajadorId=${t.id}`))
    expect(res.status).toBe(200)
    expect((await res.json()).resumen.monto).toBe(1234.56)
  })

  it('conserva el descuento autorizado de main al pagar comisión como Contador, sin crear liquidación', async () => {
    const t = await db.trabajador.create({ data: { nombre: 'Comisión con deuda sintética', rol: 'SELLADOR', tipoPago: 'COMISION' } })
    await db.produccion.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(hoy), turno: 'JORNADA', comSellTotal: 10000,
      items: { create: { producto: 'PACA_AGUA', producido: 10, comSellador: 10000 } } } })
    const deuda = await db.deudaTrabajador.create({ data: { trabajadorId: t.id, tipo: 'PRESTAMO', descripcion: 'Plan sintético vigente',
      fecha: startOfDayBogota(hoy), montoOriginal: 9000, montoPendiente: 9000, plazoDias: 3 } })
    await db.autorizacionDescuentoDeuda.create({ data: { trabajadorId: t.id, porcentaje: 30, referencia: 'Autorización sintética', registradaPorId: adminId } })
    const body = { trabajadorId: t.id, fecha: hoy, fechaPagoReal: hoy, concepto: 'PRODUCCION', metodo: 'EFECTIVO',
      offlineId: randomUUID(), montoEsperado: 10000, descuentoEsperado: 3000 }
    const res = await comision(req('/api/nomina/dia/pagar', body))
    expect(res.status).toBe(201)
    expect((await res.json()).pago).toMatchObject({ monto: 10000, descuentoDeuda: 3000, neto: 7000 })
    const antesDelReintento = await estadoFinanciero()
    expect((await comision(req('/api/nomina/dia/pagar', body))).status).toBe(200)
    expect(await estadoFinanciero()).toBe(antesDelReintento)
    expect(Number((await db.deudaTrabajador.findUniqueOrThrow({ where: { id: deuda.id } })).montoPendiente)).toBe(6000)
    const deducciones = await db.deduccionDeuda.findMany({ where: { deudaId: deuda.id } })
    expect(deducciones).toHaveLength(1)
    expect(deducciones[0].nominaId).toBeNull()
    expect(Number(deducciones[0].monto)).toBe(3000)
    expect(await db.nomina.count({ where: { trabajadorId: t.id } })).toBe(0)
  })
})
