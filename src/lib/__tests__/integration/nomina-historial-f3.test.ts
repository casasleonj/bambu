// @tests #1010 F3 — PostgreSQL sintético, handlers existentes y trazabilidad sin mover dinero.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: (...args: unknown[]) => unknown) => fn, revalidateTag: vi.fn() }))
// Algunos handlers de escritura devuelven la respuesta antes de que termine
// logAudit(). Observar las promesas reales sin suprimir ninguna auditoría: la
// foto antes/después de las lecturas no debe capturar escrituras previas en vuelo.
const auditorias = vi.hoisted(() => ({ pendientes: [] as Promise<void>[] }))
vi.mock('@/lib/audit', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/audit')>()
  return { ...real, logAudit: (...args: Parameters<typeof real.logAudit>) => {
    const resultado = real.logAudit(...args)
    auditorias.pendientes.push(resultado)
    return resultado
  } }
})
async function esperarAuditorias() {
  while (auditorias.pendientes.length > 0) await Promise.all(auditorias.pendientes.splice(0))
}
const auth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => auth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma as db, resetAndSeed, disconnect, getAdminUser } from './setup'
import { GET } from '@/app/api/nomina/comisiones/route'
import { POST as pagar } from '@/app/api/nomina/dia/pagar/route'
import { POST as crearNomina } from '@/app/api/nomina/route'
import { PUT as accionNomina } from '@/app/api/nomina/[id]/route'
import { POST as corregir } from '@/app/api/nomina/pagos-comision/[id]/corregir-fecha/route'
import { POST as entregar } from '@/app/api/pedidos/[id]/gestion-admin/entrega/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { startOfDayBogota, todayStringBogota, endOfDayBogota } from '@/lib/dates'
import { comisionPagadaEnCaja, comisionPagadaOtrosMedios } from '@/lib/comision-pagada'
import { CLAVE_GESTION_ADMIN_SIN_EMBARQUE } from '@/lib/gestion-admin'
import type { DetalleComision, ListaComisiones } from '@/app/(app)/nomina/nomina-client/historial-datos'

let adminId: string
let telefonoSecuencia = 0
const hoy = todayStringBogota()
const fecha = (offset: number) => new Date(+startOfDayBogota(hoy) + offset * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const req = (path: string, body: unknown, method = 'POST') => new NextRequest(`http://localhost${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const como = (role: string) => auth.mockResolvedValue({ user: { id: adminId, role }, expires: '2099-01-01T00:00:00Z' })
async function trabajador() {
  return db.trabajador.create({ data: { nombre: `F3 sintético ${randomUUID()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true, comRepartAgua: 250 } })
}
async function pedidoEntregado(trabajadorId: string, solicitado: number, entregado = solicitado, trabajo = hoy) {
  const c = await db.cliente.create({ data: { nombre: `Cliente F3 sintético ${randomUUID()}`, telefono: `300101${String(++telefonoSecuencia).padStart(4, '0')}`, direccion: 'Dirección sintética', barrio: 'Centro', limitePedidosFiados: 100 } })
  const { pedido } = await crearPedidoUseCase.execute({ clienteId: c.id, canal: 'DOMICILIO', origen: 'PEDIDO',
    items: [{ producto: 'PACA_AGUA', cantidad: solicitado }], pagos: [], createdById: adminId, createdByRole: 'ADMIN', offlineId: randomUUID() })
  const res = await entregar(req(`/api/pedidos/${pedido.id}/gestion-admin/entrega`, {
    repartidorId: trabajadorId, itemsEntregados: [{ producto: 'PACA_AGUA', cantidad: entregado }],
    fechaEntrega: startOfDayBogota(trabajo).toISOString(), precisionFecha: 'DIA', promesaPagoFecha: fecha(3), offlineId: randomUUID(),
  }), { params: Promise.resolve({ id: pedido.id }) })
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
  return pedido
}
async function pagoDiario(trabajadorId: string, concepto = 'REPARTO', metodo = 'EFECTIVO', offlineId = randomUUID(), montoEsperado?: number) {
  return pagar(req('/api/nomina/dia/pagar', { trabajadorId, concepto, metodo, offlineId, fecha: hoy, fechaPagoReal: hoy, montoEsperado }))
}
async function lista(trabajadorId: string, desde = hoy, hasta = desde, porFecha = 'TRABAJO', extra = '') {
  const res = await GET(new NextRequest(`http://localhost/api/nomina/comisiones?trabajadorId=${trabajadorId}&desde=${desde}&hasta=${hasta}&porFecha=${porFecha}${extra}`))
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
  return await res.json() as ListaComisiones
}
async function detalle(trabajadorId: string, concepto = 'REPARTO', fechaTrabajo = hoy) {
  const res = await GET(new NextRequest(`http://localhost/api/nomina/comisiones?modo=detalle&trabajadorId=${trabajadorId}&fechaTrabajo=${fechaTrabajo}&concepto=${concepto}`))
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
  return (await res.json() as { detalle: DetalleComision }).detalle
}
const estadoFinanciero = async () => {
  await esperarAuditorias()
  return Promise.all([
    db.pagoComisionRepartidor.findMany({ orderBy: { id: 'asc' } }), db.pagoComisionEvidencia.findMany({ orderBy: { pagoId: 'asc' } }),
    db.pagoComisionFechaCorreccion.findMany({ orderBy: { id: 'asc' } }), db.nomina.findMany({ orderBy: { id: 'asc' } }),
    db.gasto.findMany({ orderBy: { id: 'asc' } }), db.cierreDia.findMany({ orderBy: { id: 'asc' } }), db.historial.findMany({ orderBy: { id: 'asc' } }),
  ])
}

describe('#1010 F3 — ciclo de lectura sin movimiento de dinero', () => {
  beforeAll(async () => {
    await resetAndSeed(); adminId = (await getAdminUser()).id
    await db.config.upsert({ where: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE }, create: { clave: CLAVE_GESTION_ADMIN_SIN_EMBARQUE, valor: 'true' }, update: { valor: 'true' } })
  })
  beforeEach(() => como('ADMIN'))
  afterAll(async () => { await esperarAuditorias(); await disconnect() })

  it('55.000 de trabajo y 20.000 pagados conservan 35.000 en AUTO, cobertura y anulación no borran el pago diario', async () => {
    const t = await trabajador()
    await pedidoEntregado(t.id, 80)
    const p = await pagoDiario(t.id, 'REPARTO', 'EFECTIVO', randomUUID(), 20000)
    expect(p.status).toBe(201)
    await pedidoEntregado(t.id, 140)
    expect((await lista(t.id)).resumen).toMatchObject({ cantidadPagos: 1, monto: 20000 })
    const auto = await crearNomina(req('/api/nomina', { trabajadorId: t.id, fechaInicio: hoy, fechaFin: hoy, tipoCalculo: 'AUTO' }))
    expect(auto.status, JSON.stringify(await auto.clone().json())).toBe(200)
    const n = await db.nomina.findFirstOrThrow({ where: { trabajadorId: t.id } })
    expect(Number(n.totalComisiones)).toBe(55000); expect(Number(n.comisionPagadaCaja)).toBe(20000); expect(Number(n.total)).toBe(35000)
    expect((await pagoDiario(t.id)).status).toBe(409)
    const put = (body: unknown) => accionNomina(req(`/api/nomina/${n.id}`, body, 'PUT'), { params: Promise.resolve({ id: n.id }) })
    expect((await put({ action: 'PAGAR', metodo: 'EFECTIVO', fueraDeCaja: true })).status).toBe(200)
    expect(await db.gasto.count({ where: { trabajadorId: t.id, categoria: 'NOMINA' } })).toBe(0)
    const antes = await estadoFinanciero()
    await lista(t.id); await detalle(t.id)
    expect(await estadoFinanciero()).toEqual(antes)
    expect((await put({ action: 'ANULAR' })).status).toBe(200)
    expect((await lista(t.id)).resumen.monto).toBe(20000)
    expect(await db.pagoComisionRepartidor.count({ where: { trabajadorId: t.id } })).toBe(1)
  })

  it('dos pagos válidos, reintento y producción del mismo trabajador no duplican pago ni evidencia; efectivo y digital concilian', async () => {
    const t = await trabajador(), k1 = randomUUID(), k2 = randomUUID()
    await pedidoEntregado(t.id, 80)
    expect((await pagoDiario(t.id, 'REPARTO', 'EFECTIVO', k1, 20000)).status).toBe(201)
    await pedidoEntregado(t.id, 140)
    expect((await pagoDiario(t.id, 'REPARTO', 'NEQUI', k2, 35000)).status).toBe(201)
    expect((await pagoDiario(t.id, 'REPARTO', 'NEQUI', k2, 35000)).status).toBe(200)
    const produccion = await db.produccion.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(hoy), turno: 'JORNADA', comSellTotal: 1234.56,
      items: { create: { producto: 'PACA_AGUA', producido: 3, comSellador: 1234.56 } } } })
    expect((await pagoDiario(t.id, 'PRODUCCION', 'DAVIPLATA', randomUUID(), 1234.56)).status).toBe(201)
    const l = await lista(t.id, hoy, hoy, 'TRABAJO', '&tamano=1')
    expect(l.resumen).toMatchObject({ cantidadPagos: 3, monto: 56234.56, efectivo: 20000, otrosMedios: 36234.56 })
    expect(l.totalJornadas).toBe(2)
    expect((await lista(t.id, hoy, hoy, 'TRABAJO', '&tamano=1&pagina=2')).resumen).toEqual(l.resumen)
    const d = await detalle(t.id)
    expect(d.pagos).toHaveLength(2)
    expect(d.evidenciasAlRegistrar.map(e => e.evidencia?.desembolsoCentavos)).toEqual([2000000, 3500000])
    expect(d.evidenciasAlRegistrar.at(-1)?.evidencia?.detalle).toMatchObject({ unidades: { agua: 220 } })
    const pr = await detalle(t.id, 'PRODUCCION')
    expect(pr.referencias).toContainEqual({ tipo: 'PRODUCCION', id: produccion.id, numero: null, disponible: true, href: null })
    expect(Number((await db.pagoComisionRepartidor.findFirstOrThrow({ where: { trabajadorId: t.id, concepto: 'PRODUCCION' } })).monto)).toBe(1234.56)
    // Los totales de caja incluyen otros fixtures del archivo: contrastar con el conjunto real por método.
    const pagosDia = await db.pagoComisionRepartidor.findMany({ where: { fechaPagoReal: startOfDayBogota(hoy) } })
    const suma = (efectivo: boolean) => pagosDia.filter(p => (p.metodo === 'EFECTIVO') === efectivo).reduce((s, p) => s + Math.round(Number(p.monto) * 100), 0) / 100
    expect(await comisionPagadaEnCaja(db, startOfDayBogota(hoy), new Date(+endOfDayBogota(hoy) + 1))).toBe(suma(true))
    expect(await comisionPagadaOtrosMedios(db, startOfDayBogota(hoy), new Date(+endOfDayBogota(hoy) + 1))).toBe(suma(false))
  })

  it('trabajo, pago y captura distintos, dos correcciones y rango parcial conservan el mismo pago', async () => {
    const t = await trabajador(), trabajo = fecha(-6), martes = fecha(-5), miercoles = fecha(-4), jueves = fecha(-3)
    const p = await db.pagoComisionRepartidor.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(trabajo), fechaPagoReal: startOfDayBogota(martes), createdAt: new Date(`${miercoles}T08:00:00-05:00`), monto: 20000, pagadoPorId: adminId } })
    await db.pagoComisionRepartidor.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(trabajo), fechaPagoReal: startOfDayBogota(jueves), monto: 35000 } })
    expect((await lista(t.id, trabajo)).resumen.monto).toBe(55000)
    const parcial = await lista(t.id, martes, martes, 'PAGO')
    expect(parcial.resumen.monto).toBe(20000); expect(parcial.jornadas[0].totalJornada?.monto).toBe(55000)
    expect((await lista(t.id, miercoles, miercoles, 'PAGO')).resumen.cantidadPagos).toBe(0)
    for (const nueva of [miercoles, jueves]) {
      const r = await corregir(req(`/api/nomina/pagos-comision/${p.id}/corregir-fecha`, { fechaPagoReal: nueva, motivo: 'Conciliación sintética de fecha', offlineId: randomUUID() }), { params: Promise.resolve({ id: p.id }) })
      expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    }
    expect((await lista(t.id, martes, martes, 'PAGO')).resumen.cantidadPagos).toBe(0)
    expect((await lista(t.id, jueves, jueves, 'PAGO')).resumen).toMatchObject({ cantidadPagos: 2, monto: 55000 })
    const d = await detalle(t.id, 'REPARTO', trabajo)
    expect(d.correcciones.map(c => c.nueva)).toEqual([miercoles, jueves])
    expect(d.correcciones.every(c => c.pagoId === p.id && !!c.por && !!c.at)).toBe(true)
    expect(d.pagos.find(q => q.id === p.id)).toMatchObject({ monto: 20000, fechaTrabajo: trabajo, registradoAt: p.createdAt.toISOString() })
  })

  it('parcial de pedido anterior, tarifa cambiada, entrega anulada e inactivo conservan el pago y su evidencia', async () => {
    const t = await trabajador()
    const p = await pedidoEntregado(t.id, 5, 3)
    await db.pedido.update({ where: { id: p.id }, data: { createdAt: startOfDayBogota(fecha(-2)) } })
    expect((await pagoDiario(t.id, 'REPARTO', 'EFECTIVO', randomUUID(), 750)).status).toBe(201)
    const antes = await detalle(t.id)
    expect(antes.evidenciasAlRegistrar[0].evidencia?.detalle).toMatchObject({ tipo: 'REPARTO', unidades: { agua: 3 } })
    expect(antes.referencias).toContainEqual({ tipo: 'PEDIDO', id: p.id, numero: p.numero, disponible: true, href: `/pedidos/${p.id}` })
    await db.trabajador.update({ where: { id: t.id }, data: { activo: false, comRepartAgua: 999 } })
    await db.pedido.update({ where: { id: p.id }, data: { estado: 'ANULADO', estadoEntrega: 'ANULADO', estadoPago: 'ANULADO' } })
    const despues = await detalle(t.id)
    expect(despues.pagos).toEqual(antes.pagos)
    expect(despues.evidenciasAlRegistrar).toEqual(antes.evidenciasAlRegistrar)
    expect((await lista(t.id)).resumen.monto).toBe(750)
    expect(despues.referencias[0].id).toBe(p.id)
  })

  it('histórico sin fuente ni fecha confirmada permanece visible sin backfill; roles se verifican también en detalle', async () => {
    const t = await trabajador(), trabajo = fecha(-6), captura = fecha(-4)
    const p = await db.pagoComisionRepartidor.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(trabajo), fechaPagoReal: null,
      createdAt: new Date(`${captura}T00:00:00-05:00`), monto: 1234.56, concepto: 'PRODUCCION', metodo: 'NEQUI' } })
    const antes = await estadoFinanciero()
    const l = await lista(t.id, captura, captura, 'PAGO')
    expect(l.resumen).toMatchObject({ monto: 1234.56, sinFechaVerificada: 1 })
    expect(l.jornadas[0].pagos[0].fechaPagoReal).toBeNull()
    const d = await detalle(t.id, 'PRODUCCION', trabajo)
    expect(d.trabajo?.hayFuentes).toBe(false)
    expect(d.evidenciasAlRegistrar).toEqual([{ pagoId: p.id, estado: 'NO_VERIFICADA', evidencia: null }])
    expect(await estadoFinanciero()).toEqual(antes)
    for (const role of ['ASISTENTE', 'REPARTIDOR', 'SELLADOR']) {
      como(role)
      expect((await GET(new NextRequest('http://localhost/api/nomina/comisiones'))).status).toBe(403)
      expect((await GET(new NextRequest(`http://localhost/api/nomina/comisiones?modo=detalle&trabajadorId=${t.id}&fechaTrabajo=${trabajo}&concepto=PRODUCCION`))).status).toBe(403)
    }
    como('CONTADOR'); expect((await lista(t.id, trabajo)).resumen.monto).toBe(1234.56)
    auth.mockResolvedValue(null)
    expect((await GET(new NextRequest('http://localhost/api/nomina/comisiones'))).status).toBe(401)
  })

  it('producción con tarifas distintas y fuente retirada conserva sus registros originales sin inventar una referencia vigente', async () => {
    const t = await trabajador()
    const a = await db.produccion.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(hoy), turno: 'MANANA', comSellTotal: 600,
      items: { create: { producto: 'PACA_AGUA', producido: 2, comSellador: 600 } } } })
    const b = await db.produccion.create({ data: { trabajadorId: t.id, fecha: startOfDayBogota(hoy), turno: 'TARDE', comSellTotal: 330,
      items: { create: { producto: 'PACA_AGUA', producido: 1, comSellador: 330 } } } })
    expect((await pagoDiario(t.id, 'PRODUCCION', 'NEQUI', randomUUID(), 930)).status).toBe(201)
    const original = await detalle(t.id, 'PRODUCCION')
    await db.produccion.delete({ where: { id: a.id } })
    await db.produccion.update({ where: { id: b.id }, data: { comSellTotal: 999 } })
    const antes = await estadoFinanciero()
    const d = await detalle(t.id, 'PRODUCCION')
    expect(d.evidenciasAlRegistrar).toEqual(original.evidenciasAlRegistrar)
    expect(d.referencias).toContainEqual({ tipo: 'PRODUCCION', id: a.id, numero: null, disponible: false, href: null })
    expect(d.totalJornada.monto).toBe(930)
    const e = d.evidenciasAlRegistrar[0].evidencia
    expect(e?.detalle.tipo).toBe('PRODUCCION')
    if (e?.detalle.tipo !== 'PRODUCCION') throw new Error('La evidencia debe conservar producción')
    expect(e.detalle.registros.flatMap(r => r.items.map(i => i.tarifaImplicitaCentavos))).toEqual([30000, 33000])
    expect(d.trabajo?.tipo === 'PRODUCCION' && d.trabajo.totalRegistrado).toBe(999)
    expect(await estadoFinanciero()).toEqual(antes)
  })
})
