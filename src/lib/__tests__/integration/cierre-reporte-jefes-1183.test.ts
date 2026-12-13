// @tests #1183 — el cierre exige los tres conteos del Reporte Jefes (servidor), guarda el corte que usa el reporte
// y la consulta del día cerrado y el PDF salen de ese mismo corte. Handlers y PostgreSQL reales.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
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
