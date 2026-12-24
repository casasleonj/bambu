// @tests #1183 — el cierre exige los tres conteos del Reporte Jefes (servidor), guarda el corte que usa el reporte
// y la consulta del día cerrado y el PDF salen de ese mismo corte. Handlers y PostgreSQL reales.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, registrarBaseDia } from './setup'

const actor = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async () => ({ user: actor })),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => {}) }))

import { GET as consultar, POST as cerrar } from '@/app/api/cierre/route'
import { GET as pdf } from '@/app/api/cierre/reporte-jefes/pdf/route'
import { startOfDayInBogota } from '@/lib/date-helpers'
import type { ReporteJefes } from '@/lib/reporte-jefes'

const post = (body: unknown) => new NextRequest('http://localhost/api/cierre', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const payload = (dia: string, conteos?: Record<string, unknown>) => ({
  fecha: dia, baseDia: 50000, salarios: 0, stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0,
  stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0, reporte: JSON.stringify({ arqueo: { 50000: 1 } }),
  ...(conteos ? { conteosReporte: conteos } : {}),
})
const ok = { tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 0 }

describe('#1183 — Reporte Jefes en el cierre (servidor)', () => {
  beforeAll(async () => { await resetAndSeed(); actor.id = (await getAdminUser()).id })
  beforeEach(async () => { await testPrisma.cierreDia.deleteMany({}) })
  afterAll(disconnect)

  it.each(['tubularesAgua', 'tubularesHielo', 'reempaquesAgua'])('una petición directa sin %s se rechaza y no cierra', async (campo) => {
    const dia = '2026-04-01'
    await registrarBaseDia(dia, 50000)
    const conteos: Record<string, unknown> = { ...ok }
    delete conteos[campo]
    const res = await cerrar(post(payload(dia, conteos)))
    expect(res.status).toBe(400)
    const cuerpo = await res.json()
    expect(cuerpo.error.code).toBe('CONTEOS_REPORTE_INVALIDOS')
    expect(Object.keys(cuerpo.error.fieldErrors)).toEqual([campo])
    expect(await testPrisma.cierreDia.count()).toBe(0)
  })

  it('sin el objeto de conteos (pantalla anterior a #1183) pide recargar y no cierra (#1219)', async () => {
    const dia = '2026-04-02'
    await registrarBaseDia(dia, 50000)
    const res = await cerrar(post(payload(dia)))
    expect(res.status).toBe(400)
    const cuerpo = await res.json()
    expect(cuerpo.error.code).toBe('PANTALLA_DESACTUALIZADA')
    expect(cuerpo.error.message).toContain('Recarga la página')
    expect(cuerpo.error.fieldErrors).toBeUndefined()
    expect(await testPrisma.cierreDia.count()).toBe(0)

    // `null` no es «campo ausente»: sigue la validación de los conteos de siempre.
    const conNull = await cerrar(post({ ...payload(dia), conteosReporte: null }))
    expect(conNull.status).toBe(400)
    expect((await conNull.json()).error.code).toBe('CONTEOS_REPORTE_INVALIDOS')
    expect(await testPrisma.cierreDia.count()).toBe(0)
  })

  it('no expone datos de caja a roles de operación sin permiso, incluso después de cerrar', async () => {
    const dia = '2026-04-07'
    await registrarBaseDia(dia, 50000)
    const req = () => new NextRequest(`http://localhost/api/cierre?fecha=${dia}`)
    const verificar = async () => {
      try {
        for (const rol of ['REPARTIDOR', 'SELLADOR']) {
          actor.role = rol
          const res = await consultar(req())
          expect(res.status).toBe(403)
          expect((await res.json()).cierre).toBeUndefined()
        }
      } finally { actor.role = 'ADMIN' }
    }
    await verificar()
    expect((await cerrar(post(payload(dia, ok)))).status).toBe(201)
    await verificar()
    expect((await consultar(req())).status).toBe(200)
  })

  it('con decimales, negativos o textos tampoco cierra', async () => {
    const dia = '2026-04-02'
    await registrarBaseDia(dia, 50000)
    for (const cuerpo of [payload(dia, { ...ok, tubularesHielo: 1.5 }), payload(dia, { ...ok, reempaquesAgua: -1 }), payload(dia, { ...ok, tubularesAgua: '3' })]) {
      expect((await cerrar(post(cuerpo))).status).toBe(400)
    }
    expect(await testPrisma.cierreDia.count()).toBe(0)
  })

  it('con los tres en 0 cierra, guarda el corte y la consulta y el PDF salen del mismo corte', async () => {
    const dia = '2026-04-03'
    await registrarBaseDia(dia, 50000)
    const res = await cerrar(post(payload(dia, { ...ok, reempaquesAgua: 7 })))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    const fila = await testPrisma.cierreDia.findUniqueOrThrow({ where: { fecha: startOfDayInBogota(dia) } })
    const guardado = (typeof fila.reporte === 'string' ? JSON.parse(fila.reporte) : fila.reporte) as { datosReporteJefes: { version: number; conteos: unknown; ventasPorPrecio: unknown } }
    expect(guardado.datosReporteJefes.version).toBe(1)
    expect(guardado.datosReporteJefes.conteos).toEqual({ tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 7, unidadesSueltas: null })
    expect(Array.isArray(guardado.datosReporteJefes.ventasPorPrecio)).toBe(true)

    const consulta = await consultar(new NextRequest(`http://localhost/api/cierre?fecha=${dia}`))
    expect(consulta.status).toBe(200)
    const reporte = (await consulta.json()).cierre.reporteJefes as ReporteJefes
    expect(reporte.conConteos).toBe(true)
    expect(reporte.archivo).toBe(`Reporte-Jefes-${dia}.pdf`)
    expect(JSON.stringify(reporte.secciones)).toContain('Reempaques de agua')

    const archivo = await pdf(new NextRequest(`http://localhost/api/cierre/reporte-jefes/pdf?fecha=${dia}`))
    expect(archivo.status).toBe(200)
    expect(archivo.headers.get('content-type')).toContain('application/pdf')
    expect(archivo.headers.get('content-disposition')).toContain(`Reporte-Jefes-${dia}.pdf`)
    const bytes = Buffer.from(await archivo.arrayBuffer())
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-')
  })

  it('conserva el detalle de deuda anterior, pagos no confirmados, gastos digitales y el corte histórico', async () => {
    const dia = '2026-04-06'
    const fecha = new Date(`${dia}T12:00:00-05:00`)
    const anterior = new Date('2026-04-05T12:00:00-05:00')
    const cliente = await testPrisma.cliente.create({ data: { nombre: 'Titular sintético', telefono: randomUUID(), direccion: 'Prueba', activo: true } })
    const negocio = await testPrisma.negocio.create({ data: { clienteId: cliente.id, nombre: 'Tienda QA 1183' } })
    const pedido = (at: Date, total: number) => testPrisma.pedido.create({ data: {
      clienteId: cliente.id, negocioId: negocio.id, canal: 'DOMICILIO', origen: 'PEDIDO',
      fecha: at, entregadoAt: at, estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PAGADO',
      total, totalPagado: total, saldo: 0, items: { create: { producto: 'PACA_AGUA', cantPedido: total / 2500, cantEntrega: total / 2500, precio: 2500, subtotal: total } },
    } })
    const hoy = await pedido(fecha, 12500), viejo = await pedido(anterior, 5000)
    await testPrisma.pago.create({ data: { pedidoId: hoy.id, monto: 5000, metodo: 'EFECTIVO', confirmacion: 'CONFIRMADO', createdAt: fecha } })
    const pendiente = await testPrisma.pago.create({ data: { pedidoId: hoy.id, monto: 7500, metodo: 'NEQUI', confirmacion: 'REPORTADO', createdAt: fecha } })
    await testPrisma.pago.create({ data: { pedidoId: viejo.id, monto: 5000, metodo: 'TRANSFERENCIA', confirmacion: 'DISCREPANTE', createdAt: fecha } })
    await testPrisma.gasto.create({ data: { categoria: 'SERVICIOS', descripcion: 'Servicio sintético digital', monto: 1000, metodoPago: 'NEQUI', fecha } })
    await registrarBaseDia(dia, 50000)
    const consulta = await consultar(new NextRequest(`http://localhost/api/cierre?fecha=${dia}`))
    const previo = (await consulta.json()).cierre
    expect(previo.desgloseCobros.total).toBe(17500)
    expect(previo.desgloseCobros.detallePagosReporte).toEqual(expect.arrayContaining([
      expect.objectContaining({ origen: 'ENTREGA', cliente: 'Tienda QA 1183', monto: 5000, confirmacion: 'CONFIRMADO' }),
      expect.objectContaining({ origen: 'ENTREGA', cliente: 'Tienda QA 1183', monto: 7500, confirmacion: 'REPORTADO' }),
      expect.objectContaining({ origen: 'CARTERA', cliente: 'Tienda QA 1183', monto: 5000, confirmacion: 'DISCREPANTE' }),
    ]))
    const res = await cerrar(post({ ...payload(dia, ok), stockIniAgua: 5, stockFinAgua: 0, reporte: JSON.stringify({ arqueo: { 50000: 1, 5000: 1 } }) }))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    const leer = async () => {
      const r = await consultar(new NextRequest(`http://localhost/api/cierre?fecha=${dia}`))
      expect(r.status).toBe(200)
      return (await r.json()).cierre.reporteJefes as ReporteJefes
    }
    const corte = await leer()
    expect(corte.resumen?.tarjetas).toEqual(expect.arrayContaining([
      expect.objectContaining({ etiqueta: 'Pagos confirmados hoy', valor: '$5.000' }),
      expect.objectContaining({ etiqueta: 'Digital sin verificar', valor: '$12.500' }),
      expect.objectContaining({ etiqueta: 'Gastos del día', valor: '$1.000' }),
    ]))
    expect(JSON.stringify(corte.secciones)).toContain('Tienda QA 1183')
    expect(JSON.stringify(corte.secciones)).toContain('["Gastos de caja","− $0"]')
    const archivo = await pdf(new NextRequest(`http://localhost/api/cierre/reporte-jefes/pdf?fecha=${dia}`))
    expect(archivo.status).toBe(200)
    expect(Buffer.from(await archivo.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-')
    // Confirmar después no cambia las cifras guardadas al cerrar.
    await testPrisma.pago.update({ where: { id: pendiente.id }, data: { confirmacion: 'CONFIRMADO', confirmadoPorId: actor.id, confirmadoAt: new Date() } })
    expect((await leer()).resumen).toEqual(corte.resumen)
    expect((await leer()).secciones.slice(0, 3)).toEqual(corte.secciones.slice(0, 3))
  })

  it('un cierre antiguo sin conteos se consulta con «Sin registrar» y no se le exige nada', async () => {
    const dia = '2026-04-04'
    await testPrisma.cierreDia.create({
      data: {
        fecha: startOfDayInBogota(dia), baseDia: 50000, efectivo: 0, transferencia: 0, nequi: 0, daviplata: 0, bono: 0,
        gastos: 0, comisiones: 0, salarios: 0, fiado: 0,
        stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0, stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0,
        aguaVendida: 0, hieloVendido: 0, reporte: JSON.stringify({ arqueo: { 50000: 1 } }),
      },
    })
    const consulta = await consultar(new NextRequest(`http://localhost/api/cierre?fecha=${dia}`))
    const reporte = (await consulta.json()).cierre.reporteJefes as ReporteJefes
    expect(reporte.conConteos).toBe(false)
    expect(JSON.stringify(reporte.secciones)).toContain('Sin registrar')
    expect((await pdf(new NextRequest(`http://localhost/api/cierre/reporte-jefes/pdf?fecha=${dia}`))).status).toBe(200)
  })

  it('el PDF de un día sin cierre responde 404 y una fecha inválida 400', async () => {
    expect((await pdf(new NextRequest('http://localhost/api/cierre/reporte-jefes/pdf?fecha=2026-04-05'))).status).toBe(404)
    expect((await pdf(new NextRequest('http://localhost/api/cierre/reporte-jefes/pdf?fecha=2026-02-30'))).status).toBe(400)
  })
})
