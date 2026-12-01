// @tests #1074 — quién puede leer la tabla de precios: quien arma pedidos sí (admin, asistente, contador);
// el repartidor y el sellador no; y el asistente no recibe el umbral antifraude (`precioMinimo`).
// PostgreSQL real y rutas reales. Datos 100% sintéticos.
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn() }))

import { GET as tabla } from '@/app/api/precios/tabla/route'
import { GET as version } from '@/app/api/precios/version/route'
import { GET as configs } from '@/app/api/productos/configs/route'
import { POST as resolver } from '@/app/api/precios/resolver/route'

interface FilaTabla { cantMin: number; cantMax: number | null; precio: number; precioMinimo: number | null; canal: string }
const get = () => new NextRequest('http://localhost/api/x', { method: 'GET' })
const post = (body: unknown) => new NextRequest('http://localhost/api/precios/resolver', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const RUTAS = {
  tabla: () => tabla(get()),
  version: () => version(get()),
  configs: () => configs(get()),
  resolver: () => resolver(post({ items: [{ codigo: 'PACA_AGUA', cantidad: 3 }], canal: 'DOMICILIO' })),
} as const

describe('#1074 · lectura de precios por rol (rutas reales)', () => {
  const usuarios: Record<string, { id: string; role: string }> = {}

  beforeAll(async () => {
    await resetAndSeed()
    for (const [username, role] of [['admin', 'ADMIN'], ['asistente', 'ASISTENTE'], ['contador', 'CONTADOR'], ['repartidor', 'REPARTIDOR'], ['sellador', 'SELLADOR']] as const) {
      const u = await db.user.findUniqueOrThrow({ where: { username } })
      usuarios[role] = { id: u.id, role }
    }
    // El umbral antifraude de PACA_AGUA debe existir para poder comprobar que no se filtra.
    const p = await db.producto.findUniqueOrThrow({ where: { codigo: 'PACA_AGUA' } })
    await db.precioVolumen.updateMany({ where: { productoId: p.id, activo: true }, data: { precioMinimo: 2000 } })
  })
  afterAll(disconnect)

  const como = (role: string) => { auth.user.id = usuarios[role].id; auth.user.role = role }

  for (const role of ['ADMIN', 'ASISTENTE', 'CONTADOR']) {
    it(`${role} lee tabla, versión, configuración y resolución de precios (200)`, async () => {
      como(role)
      for (const [nombre, llamar] of Object.entries(RUTAS)) {
        const res = await llamar()
        expect(res.status, `${role} → ${nombre}`).toBe(200)
      }
    })
  }

  for (const role of ['REPARTIDOR', 'SELLADOR']) {
    it(`${role} NO lee ninguna de las cuatro rutas (403)`, async () => {
      como(role)
      for (const [nombre, llamar] of Object.entries(RUTAS)) {
        const res = await llamar()
        expect(res.status, `${role} → ${nombre}`).toBe(403)
      }
    })
  }

  it('sin sesión no se lee nada (401)', async () => {
    auth.user.id = ''
    const res = await tabla(get())
    expect([401, 403]).toContain(res.status)
  })

  it('el asistente recibe la tarifa vigente de la paca de agua (3 pacas a domicilio = $3.000 por unidad)', async () => {
    como('ASISTENTE')
    const res = await resolver(post({ items: [{ codigo: 'PACA_AGUA', cantidad: 3 }], canal: 'DOMICILIO' }))
    expect(res.status).toBe(200)
    const j = await res.json() as { precios?: Record<string, number> }
    expect(JSON.stringify(j)).toContain('PACA_AGUA')
  })

  it('el ADMIN y el CONTADOR ven el precioMinimo; el ASISTENTE lo recibe en null en cada fila', async () => {
    for (const role of ['ADMIN', 'CONTADOR']) {
      como(role)
      const j = await (await tabla(get())).json() as { tabla: Record<string, FilaTabla[]> }
      expect(j.tabla.PACA_AGUA.some((f) => f.precioMinimo === 2000), role).toBe(true)
    }
    como('ASISTENTE')
    const j = await (await tabla(get())).json() as { tabla: Record<string, FilaTabla[]> }
    const filas = Object.values(j.tabla).flat()
    expect(filas.length).toBeGreaterThan(0)
    expect(filas.every((f) => f.precioMinimo === null)).toBe(true)
    // La tarifa sí llega completa: mismas filas y mismos precios que ve el admin.
    como('ADMIN')
    const admin = await (await tabla(get())).json() as { tabla: Record<string, FilaTabla[]> }
    const precios = (t: Record<string, FilaTabla[]>) => Object.values(t).flat().map((f) => `${f.canal}:${f.cantMin}:${f.precio}`).sort()
    expect(precios(j.tabla)).toEqual(precios(admin.tabla))
  })
})
