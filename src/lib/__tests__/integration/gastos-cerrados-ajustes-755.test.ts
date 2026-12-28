import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect, getAdminUser } from './setup'
import { startOfDayInBogota } from '@/lib/date-helpers'
import * as audit from '@/lib/audit'
import { registrarCorreccionGasto, sumarGastosVigentes, leerEstadoCorreccionGasto } from '@/lib/gastos-correcciones'
import { PrismaGastosRepository } from '@/modules/dashboard/infrastructure/operaciones.repository'
import { construirReporteJefes, cierreGuardadoDesdeFila } from '@/lib/reporte-jefes'
const actor = { id: '', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async (roles: string | string[]) => (Array.isArray(roles) ? roles : [roles]).includes(actor.role) ? { user: actor } : new Response(null, { status: 403 })),
}))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
import { POST, GET } from '@/app/api/gastos/[id]/ajustes/route'
import { GET as LISTAR } from '@/app/api/gastos/route'
import { PATCH } from '@/app/api/gastos/[id]/route'
import { GET as CIERRE } from '@/app/api/cierre/route'
const DIA = '2026-01-12', inicio = startOfDayInBogota(DIA), fin = new Date(inicio.getTime() + 86400000)
let admin = '', contador = ''
async function gasto(extra = {}) {
  return db.gasto.create({ data: { categoria: 'INSUMOS', descripcion: 'Comprobante sintético de bolsas', monto: '30000', metodoPago: 'EFECTIVO', createdById: admin,
    fecha: inicio, createdAt: inicio, ...extra } })
}
async function cerrado(id: string, reporte = true) {
  return db.cierreDia.create({ data: { fecha: inicio, gastos: '30000', netoCaja: '70000', cerradoPor: admin,
    horaCierre: new Date(inicio.getTime() + 20 * 3600000), reporte: reporte ? { gastosDelDia: [{ id, monto: 30000, metodoPago: 'EFECTIVO' }] } : {} } })
}
const payload = (extra = {}) => ({ solicitudId: randomUUID(), revision: 0, versionGasto: 0, tipo: 'IMPORTE', monto: '20000', motivo: 'Error de digitación respaldado', evidencia: 'Comprobante sintético C-123', confirmarRegistroOriginal: true, ...extra })
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const req = (id: string, body: object) => POST(new NextRequest(`http://localhost/api/gastos/${id}/ajustes`, { method: 'POST', body: JSON.stringify(body) }), params(id))
const consulta = (id: string, page = '1') => GET(new NextRequest(`http://localhost/api/gastos/${id}/ajustes?page=${page}`), params(id))
const total = () => db.$transaction(tx => sumarGastosVigentes(tx, { fecha: { gte: inicio, lt: fin } }), { isolationLevel: 'RepeatableRead' })

describe('#755 ajustes de gastos cerrados · PostgreSQL sintético', () => {
  beforeAll(async () => { await resetAndSeed(); admin = (await getAdminUser()).id; contador = (await db.user.findUniqueOrThrow({ where: { username: 'contador' } })).id })
  beforeEach(async () => {
    vi.restoreAllMocks(); actor.id = admin; actor.role = 'ADMIN'
    const url = new URL(process.env.DATABASE_URL ?? '')
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || process.env.NODE_ENV !== 'test') throw new Error('Solo base local de prueba')
    await db.$executeRaw`TRUNCATE TABLE "CorreccionGasto", "Gasto", "CierreDia", "Historial" CASCADE`
  })
  afterAll(disconnect)

  it('corrige el registro sin editar original, snapshot ni crear dinero para hoy', async () => {
    const g = await gasto(), c = await cerrado(g.id)
    const reporteAntes = construirReporteJefes(cierreGuardadoDesdeFila(c, DIA))
    const res = await req(g.id, payload()); expect(res.status).toBe(201)
    expect(await db.gasto.findUniqueOrThrow({ where: { id: g.id } })).toEqual(g)
    expect(await db.cierreDia.findUniqueOrThrow({ where: { id: c.id } })).toEqual(c)
    const cierreDespues = await db.cierreDia.findUniqueOrThrow({ where: { id: c.id } })
    expect(construirReporteJefes(cierreGuardadoDesdeFila(cierreDespues, DIA))).toEqual(reporteAntes)
    expect((await total()).toFixed(2)).toBe('20000.00')
    expect(await db.gasto.count()).toBe(1)
    const h = await db.historial.findFirstOrThrow({ where: { entidad: 'CorreccionGasto' } })
    expect(h.usuarioId).toBe(admin); expect(JSON.parse(h.datos)).toMatchObject({ sinMovimientoDeDinero: true, antes: { monto: '30000.00' }, despues: { monto: '20000.00' } })
  })
  it('dos correcciones sucesivas dan 25.000; un reintento antiguo devuelve la proyección vigente', async () => {
    const g = await gasto(); await cerrado(g.id); const p = payload()
    expect((await req(g.id, p)).status).toBe(201)
    expect((await req(g.id, payload({ revision: 1, monto: '25000' }))).status).toBe(201)
    const replay = await req(g.id, p); expect(replay.status).toBe(200)
    const result = await replay.json(); expect(result.deduped).toBe(true); expect(Number(result.vigente.monto)).toBe(25000)
    expect((await total()).toFixed(2)).toBe('25000.00'); expect(await db.correccionGasto.count()).toBe(2)
    expect(await db.historial.count({ where: { entidad: 'CorreccionGasto' } })).toBe(2)
  })
  it('dos envíos simultáneos de la misma solicitud producen un ajuste y una auditoría', async () => {
    const g = await gasto(); await cerrado(g.id); const p = payload()
    const results = await Promise.all([req(g.id, p), req(g.id, p)])
    expect(results.map(r => r.status).sort()).toEqual([200, 201]); expect(await db.correccionGasto.count()).toBe(1)
    expect(await db.historial.count({ where: { entidad: 'CorreccionGasto' } })).toBe(1)
  })
  it('dos editores distintos no sobrescriben la misma revisión', async () => {
    const g = await gasto(); await cerrado(g.id)
    const results = await Promise.all([req(g.id, payload()), req(g.id, payload({ monto: '21000' }))])
    expect(results.map(r => r.status).sort()).toEqual([201, 409]); expect(await db.correccionGasto.count()).toBe(1)
  })
  it('la misma clave con otro contenido o actor se rechaza sin modificar la revisión', async () => {
    const g = await gasto(); await cerrado(g.id); const p = payload(); await req(g.id, p)
    expect((await req(g.id, { ...p, monto: '21000' })).status).toBe(409)
    const otro = await db.user.create({ data: { username: randomUUID(), password: 'SINTETICA-NO-LOGIN', rol: 'ADMIN' } })
    await expect(registrarCorreccionGasto(db, g.id, p, otro.id)).rejects.toMatchObject({ code: 'GASTO_AJUSTE_SOLICITUD_CONFLICTO' })
    expect(await db.correccionGasto.count()).toBe(1)
  })
  it('cambia medio sin alterar importe ni salida de caja histórica', async () => {
    const g = await gasto(), c = await cerrado(g.id)
    const p = payload(); const { monto: omitido, ...base } = p; expect(omitido).toBe('20000')
    expect((await req(g.id, { ...base, tipo: 'MEDIO', metodoPago: 'NEQUI' })).status).toBe(201)
    const r = await (await consulta(g.id)).json(); expect(r.vigente.metodoPago).toBe('NEQUI'); expect(Number(r.vigente.monto)).toBe(30000)
    expect(await db.cierreDia.findUnique({ where: { id: c.id } })).toEqual(c)
  })
  it('reclasifica fuera de caja sin reescribir snapshot, preserva ajustes de importe y reintentos', async () => {
    const g = await gasto(), c = await cerrado(g.id)
    const { monto, ...p } = payload(); expect(monto).toBe('20000')
    const medio = { ...p, tipo: 'MEDIO', metodoPago: 'FUERA_DE_CAJA' }
    expect((await req(g.id, medio)).status).toBe(201)
    expect((await req(g.id, medio)).status).toBe(200)
    expect((await req(g.id, payload({ revision: 1, monto: '25000' }))).status).toBe(201)
    const actual = await (await consulta(g.id)).json()
    expect(actual.vigente).toMatchObject({ metodoPago: 'FUERA_DE_CAJA', revisionAjuste: 2 })
    expect(actual.historial[0]).toMatchObject({ metodoAnterior: 'FUERA_DE_CAJA', metodoNuevo: 'FUERA_DE_CAJA' })
    expect(actual.historial[1]).toMatchObject({ metodoAnterior: 'EFECTIVO', metodoNuevo: 'FUERA_DE_CAJA' })
    expect((await total()).toFixed(2)).toBe('25000.00')
    expect(await db.gasto.findUnique({ where: { id: g.id } })).toEqual(g)
    expect(await db.cierreDia.findUnique({ where: { id: c.id } })).toEqual(c)
  })
  it('anular un duplicado conserva su fila y no registra un reintegro', async () => {
    const g = await gasto(), c = await cerrado(g.id); const { monto, ...p } = payload(); expect(monto).toBe('20000')
    expect((await req(g.id, { ...p, tipo: 'ANULAR' })).status).toBe(201)
    expect((await total()).toFixed(2)).toBe('0.00'); expect(await db.gasto.findUnique({ where: { id: g.id } })).toEqual(g)
    expect(await db.cierreDia.findUnique({ where: { id: c.id } })).toEqual(c)
    const r = await (await consulta(g.id)).json(); expect(r.vigente.anuladoPorAjuste).toBe(true)
  })
  it('el contador consulta, pero ni la API ni el servicio le permiten escribir', async () => {
    const g = await gasto(); await cerrado(g.id); actor.id = contador; actor.role = 'CONTADOR'
    expect((await req(g.id, payload())).status).toBe(403)
    const r = await consulta(g.id); expect(r.status).toBe(200); expect((await r.json()).puedeAjustar).toBe(false)
    await expect(registrarCorreccionGasto(db, g.id, payload(), contador)).rejects.toMatchObject({ status: 403 })
    actor.role = 'ASISTENTE'; expect((await consulta(g.id)).status).toBe(403)
    expect(await db.correccionGasto.count()).toBe(0)
  })
  it('la lectura y escritura rechazan un administrador desactivado aunque la sesión conserve el rol', async () => {
    const g = await gasto(); await cerrado(g.id)
    const inactivo = await db.user.create({ data: { username: randomUUID(), password: 'SINTETICA', rol: 'ADMIN', activo: false } })
    actor.id = inactivo.id
    expect((await consulta(g.id)).status).toBe(403)
    expect((await req(g.id, payload())).status).toBe(403)
    expect(await db.correccionGasto.count()).toBe(0)
  })
  it('no expone el historial tras retirar el permiso aunque el token aún declare ADMIN', async () => {
    const g = await gasto(); await cerrado(g.id); await req(g.id, payload())
    const limitado = await db.user.create({ data: { username: randomUUID(), password: 'SINTETICA', rol: 'ASISTENTE' } })
    actor.id = limitado.id
    expect((await consulta(g.id)).status).toBe(403)
    const r = await (await CIERRE(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))).json()
    expect(r.cierre.correccionesGastos).toBeUndefined()
  })
  it('protege días abiertos, nómina, comisión, embarque y procedencia no verificable', async () => {
    const abierto = await gasto(); expect((await req(abierto.id, payload())).status).toBe(422)
    await cerrado(abierto.id)
    for (const data of [{ categoria: 'NÓMINA' }, { categoria: 'Comisiones' }, { esPagoPersonal: true }, { descripcion: 'Reversión nómina anulada - sintética' }, { createdById: null }]) {
      const g = await gasto(data); expect((await req(g.id, payload())).status).toBe(422)
    }
    expect(await db.correccionGasto.count()).toBe(0)
  })
  it('un cierre sin desglose devuelve No verificable sin ocultar el ajuste ni sustituirlo por cero', async () => {
    const g = await gasto(); await cerrado(g.id, false); await req(g.id, payload())
    const r = await (await consulta(g.id)).json(); expect(r.evidenciaCierre.estado).toBe('NO_VERIFICABLE'); expect(r.historial).toHaveLength(1); expect(Number(r.vigente.monto)).toBe(20000)
  })
  it('demuestra inclusión solo si existe evidencia individual en el snapshot', async () => {
    const g = await gasto(); await cerrado(g.id); const r = await (await consulta(g.id)).json()
    expect(r.evidenciaCierre).toMatchObject({ estado: 'VERIFICABLE', monto: 30000 })
  })
  it('conserva centavos y rechaza fracciones, negativos, falta de evidencia o cambio de fecha', async () => {
    const g = await gasto(); await cerrado(g.id)
    for (const extra of [{ monto: '1.001' }, { monto: 20000.57000000001 }, { monto: 0.000000001 }, { monto: '-1' }, { monto: '0' }, { monto: '100000000' }, { evidencia: '' }, { confirmarRegistroOriginal: false }, { fecha: '2026-01-11' }]) expect((await req(g.id, payload(extra))).status).toBe(400)
    expect((await req(g.id, payload({ monto: '20000.57' }))).status).toBe(201)
    expect((await total()).toFixed(2)).toBe('20000.57')
  })
  it('un fallo de auditoría revierte la corrección entera', async () => {
    const g = await gasto(); await cerrado(g.id)
    vi.spyOn(audit, 'logAudit').mockRejectedValueOnce(new Error('Fallo sintético de auditoría'))
    expect((await req(g.id, payload())).status).toBe(500); expect(await db.correccionGasto.count()).toBe(0)
    expect((await total()).toFixed(2)).toBe('30000.00')
  })
  it('el original cambiado fuera del procedimiento impide encadenar otra corrección', async () => {
    const g = await gasto(); await cerrado(g.id); await req(g.id, payload())
    await db.gasto.update({ where: { id: g.id }, data: { notas: 'Cambio externo sintético' } })
    expect((await req(g.id, payload({ revision: 1, monto: '25000' }))).status).toBe(409)
    const r = await (await consulta(g.id)).json(); expect(r.originalCompatible).toBe(false); expect(r.puedeAjustar).toBe(false)
  })
  it('las revisiones no admiten edición ni borrado físico; el original tiene FK protegida', async () => {
    const g = await gasto(); await cerrado(g.id); await req(g.id, payload())
    const a = await db.correccionGasto.findFirstOrThrow()
    await expect(db.correccionGasto.update({ where: { id: a.id }, data: { motivo: 'Intento de reescritura' } })).rejects.toThrow()
    await expect(db.correccionGasto.delete({ where: { id: a.id } })).rejects.toThrow()
    await expect(db.gasto.delete({ where: { id: g.id } })).rejects.toThrow()
    expect(await db.correccionGasto.count()).toBe(1)
  })
  it('RLS permite leer al rol privado y no instala una política pública', async () => {
    const g = await gasto(); await cerrado(g.id); await req(g.id, payload())
    const resultado = await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL ROLE app_write`
      return tx.correccionGasto.count({ where: { gastoId: g.id } })
    })
    expect(resultado).toBe(1)
    const politicas = await db.$queryRaw<Array<{ roles: string[] }>>`SELECT roles FROM pg_policies WHERE tablename='CorreccionGasto' AND schemaname='public'`
    expect(politicas).toEqual([{ roles: ['app_write'] }])
  })
  it('lista paginada y total del rango coinciden con Dashboard, con más de veinte gastos', async () => {
    const g = await gasto(); await cerrado(g.id); await req(g.id, payload())
    for (let i = 0; i < 22; i++) await gasto({ monto: '1.01' })
    const r = await LISTAR(new NextRequest(`http://localhost/api/gastos?fecha=${DIA}&origen=OPERATIVO&page=2`))
    expect(r.status).toBe(200); const b = await r.json(); expect(b.total).toBe(23); expect(b.data).toHaveLength(3)
    expect(b.montoTotal).toBe(20022.22)
    expect(await new PrismaGastosRepository(db).sumByDateRange(inicio, fin)).toBe(b.montoTotal)
  })
  it('consulta del cierre añade novedades sin reemplazar las cifras guardadas ni exponerlas a otros roles', async () => {
    const g = await gasto(), c = await cerrado(g.id); await req(g.id, payload())
    const r = await CIERRE(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`)); expect(r.status).toBe(200)
    const b = await r.json(); expect(b.cierre.totalGastos).toBe(30000); expect(b.cierre.correccionesGastos.total).toBe(1)
    expect(await db.cierreDia.findUnique({ where: { id: c.id } })).toEqual(c)
    actor.role = 'ASISTENTE'; const otro = await (await CIERRE(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))).json()
    expect(otro.cierre.correccionesGastos).toBeUndefined()
  })
  it('consultar historial, paginar y seguir usando PATCH cerrado son operaciones sin escrituras', async () => {
    const g = await gasto(); await cerrado(g.id); await req(g.id, payload())
    const antes = await db.historial.count()
    await consulta(g.id); await consulta(g.id, '2'); expect((await consulta(g.id, '-1')).status).toBe(400)
    const r = await PATCH(new NextRequest(`http://localhost/api/gastos/${g.id}`, { method: 'PATCH', body: JSON.stringify({ accion: 'ANULAR', version: 0, motivo: 'Intento por ruta anterior', motivoOrigen: 'REGISTRO_DUPLICADO', confirmarOperacionNoReal: true }) }), params(g.id))
    expect(r.status).toBe(409); expect(await db.historial.count()).toBe(antes)
    expect((await db.$transaction(tx => leerEstadoCorreccionGasto(tx, g.id))).vigente.revisionAjuste).toBe(1)
  })
})
