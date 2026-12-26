// @tests #444 (épica #447) — lista de casos por revisar y su resolución.
//
// Decisión de Ernei (21 dic, maqueta aprobada «Con descontar»): los casos que deja el
// cierre se listan por repartidor hasta que alguien los marca revisados (sin cargo, con
// nota) o descuenta un faltante con el nombre de quien autoriza. Solo ADMIN y ASISTENTE.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect, getAdminUser, uniqueId } from './setup'

const actor = { id: '', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async (roles: string | string[]) => (Array.isArray(roles) ? roles : [roles]).includes(actor.role) ? { user: actor } : new Response(null, { status: 403 })),
}))
import { cargarResumenCasosPendientesEmbarques } from '@/lib/embarques-casos-pendientes'
import { GET } from '@/app/api/responsabilidades/route'
import { POST as RESOLVER } from '@/app/api/responsabilidades/[id]/resolver/route'

let admin = '', asistente = ''
const listar = async () => GET(new NextRequest('http://localhost/api/responsabilidades'))
const resolver = (id: string, body: object) =>
  RESOLVER(new NextRequest(`http://localhost/api/responsabilidades/${id}/resolver`, { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })

async function embarque(nombre: string) {
  const t = await db.trabajador.create({ data: { nombre: `${nombre} ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
  const e = await db.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'CERRADO', baseDinero: 0 } })
  return { t, e }
}
const caso = (embarqueId: string, trabajadorId: string, data: { tipo: string; descripcion: string; montoEstimado: number; estado?: 'ABIERTA' | 'RESUELTA_SIN_CARGO' }) =>
  db.responsibilityCase.create({ data: { embarqueId, trabajadorId, ...data } })

describe('#444 — casos por revisar', () => {
  beforeAll(async () => {
    await resetAndSeed()
    admin = (await getAdminUser()).id
    asistente = (await db.user.findUniqueOrThrow({ where: { username: 'asistente' } })).id
  })
  beforeEach(() => { actor.id = admin; actor.role = 'ADMIN' })
  afterAll(disconnect)

  it('#1332 B filtra embarque y sólo casos pendientes con monto exacto',async()=>{
    const {t,e}=await embarque('QA revisado')
    const otro=await embarque('QA otro')
    const faltante=await caso(e.id,t.id,{tipo:'FALTANTE_CAJA',descripcion:'Faltante QA',montoEstimado:100.01})
    await caso(e.id,t.id,{tipo:'FALTANTE_CAJA',descripcion:'Resuelto QA',montoEstimado:20000,estado:'RESUELTA_SIN_CARGO'})
    await caso(otro.e.id,otro.t.id,{tipo:'FALTANTE_CAJA',descripcion:'Otro QA',montoEstimado:1})
    actor.id=asistente;actor.role='ASISTENTE'
    const listado=await GET(new NextRequest('http://localhost/api/responsabilidades?embarqueId='+e.id))
    expect(listado.status).toBe(200)
    expect((await listado.json()).casos.map((c:{id:string})=>c.id)).toEqual([faltante.id])
    const mapa=await cargarResumenCasosPendientesEmbarques(db,[e.id,otro.e.id],'ASISTENTE')
    expect(mapa.get(e.id)?.faltanteCaja).toEqual({cantidad:1,monto:100.01})
    expect(mapa.get(otro.e.id)?.faltanteCaja).toEqual({cantidad:1,monto:1})
    expect((await cargarResumenCasosPendientesEmbarques(db,[e.id],'REPARTIDOR')).size).toBe(0)
    actor.id=admin;actor.role='ADMIN'
    expect((await resolver(faltante.id,{resolucion:'SIN_CARGO',motivo:'Revisado QA'})).status).toBe(200)
    expect((await cargarResumenCasosPendientesEmbarques(db,[e.id],'ADMIN')).has(e.id)).toBe(false)
  })
  it('lista solo los abiertos de inventario y caja, con embarque, repartidor, etiqueta y quién puede autorizar', async () => {
    const { t, e } = await embarque('Luis')
    const sob = await caso(e.id, t.id, { tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Sobrante sin explicar: 1 Paca Agua', montoEstimado: 0 })
    const fal = await caso(e.id, t.id, { tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Discrepancia conciliacion: 1 PACA_AGUA', montoEstimado: 2800 })
    await caso(e.id, t.id, { tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Sobrante sin explicar: 2 Paca Hielo. Revisado por Ana', montoEstimado: 0, estado: 'RESUELTA_SIN_CARGO' })
    await caso(e.id, t.id, { tipo: 'FIADO_NO_COBRADO', descripcion: 'fiado', montoEstimado: 1000 })

    const res = await listar()
    expect(res.status).toBe(200)
    const body = await res.json()
    const mios = body.casos.filter((c: { trabajador: { id: string } }) => c.trabajador.id === t.id)
    expect(mios.map((c: { id: string }) => c.id).sort()).toEqual([sob.id, fal.id].sort())
    const s = mios.find((c: { id: string }) => c.id === sob.id)
    expect(s).toMatchObject({ etiqueta: 'SOBRANTE', puedeDescontar: false, embarque: { id: e.id, numero: e.numero } })
    expect(mios.find((c: { id: string }) => c.id === fal.id)).toMatchObject({ etiqueta: 'FALTANTE_INVENTARIO', puedeDescontar: true, montoEstimado: 2800 })
    // El resumen de 30 días cuenta también los ya revisados (sirve para ver si alguien repite).
    expect(body.resumen.find((r: { trabajadorId: string }) => r.trabajadorId === t.id)).toMatchObject({ total: 3, sobrantes: 2, faltantes: 1 })
    expect(body.autorizadores.map((a: { id: string }) => a.id)).toContain(admin)
    expect(body.autorizadores.map((a: { id: string }) => a.id)).not.toContain(asistente)
  })

  it('marcar revisado guarda quién revisó y la nota, y el caso sale de la lista', async () => {
    actor.id = asistente; actor.role = 'ASISTENTE'
    const { t, e } = await embarque('Rev')
    const c = await caso(e.id, t.id, { tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Sobrante sin explicar: 1 Paca Agua', montoEstimado: 0 })
    const res = await resolver(c.id, { resolucion: 'SIN_CARGO', motivo: 'Error de conteo' })
    expect(res.status).toBe(200)
    const despues = await db.responsibilityCase.findUniqueOrThrow({ where: { id: c.id } })
    expect(despues).toMatchObject({ estado: 'RESUELTA_SIN_CARGO', resueltoPorId: asistente })
    expect(despues.descripcion).toBe('Sobrante sin explicar: 1 Paca Agua. Revisado por Asistente: «Error de conteo»')
    const ids = (await (await listar()).json()).casos.map((x: { id: string }) => x.id)
    expect(ids).not.toContain(c.id)
  })

  it('descontar un faltante crea el descuento del repartidor con quien autoriza', async () => {
    const { t, e } = await embarque('Desc')
    const c = await caso(e.id, t.id, { tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Discrepancia conciliacion: 1 PACA_AGUA', montoEstimado: 2800 })
    const res = await resolver(c.id, { resolucion: 'CON_CARGO', autorizadoPorId: admin })
    expect(res.status).toBe(200)
    const despues = await db.responsibilityCase.findUniqueOrThrow({ where: { id: c.id } })
    expect(despues).toMatchObject({ estado: 'RESUELTA_CON_CARGO', autorizadoPorId: admin, hechoEconomicoTipo: 'DESCUENTO' })
    const d = await db.descuentoRepartidor.findUniqueOrThrow({ where: { id: despues.hechoEconomicoId! } })
    expect(Number(d.monto)).toBe(2800)
    expect(d.trabajadorId).toBe(t.id)
  })

  it('descontar exige que autorice un administrador activo', async () => {
    const { t, e } = await embarque('NoAut')
    const c = await caso(e.id, t.id, { tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Discrepancia conciliacion: 1 PACA_AGUA', montoEstimado: 2800 })
    const res = await resolver(c.id, { resolucion: 'CON_CARGO', autorizadoPorId: asistente })
    expect(res.status).toBe(403)
    expect((await db.responsibilityCase.findUniqueOrThrow({ where: { id: c.id } })).estado).toBe('ABIERTA')
  })

  it('el usuario técnico del sistema no aparece ni puede autorizar un descuento (QA ronda 3)', async () => {
    const sistema = await db.user.upsert({
      where: { username: 'system@bambu.local' }, update: { rol: 'ADMIN', activo: true },
      create: { username: 'system@bambu.local', password: 'x', nombre: 'Sistema', rol: 'ADMIN', activo: true },
    })
    expect((await (await listar()).json()).autorizadores.map((a: { id: string }) => a.id)).not.toContain(sistema.id)
    const { t, e } = await embarque('Sis')
    const c = await caso(e.id, t.id, { tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Discrepancia conciliacion: 1 PACA_AGUA', montoEstimado: 2800 })
    expect((await resolver(c.id, { resolucion: 'CON_CARGO', autorizadoPorId: sistema.id })).status).toBe(403)
  })

  it('contador y repartidor no ven la lista', async () => {
    for (const role of ['CONTADOR', 'REPARTIDOR']) {
      actor.role = role
      expect((await listar()).status).toBe(403)
    }
  })
})
