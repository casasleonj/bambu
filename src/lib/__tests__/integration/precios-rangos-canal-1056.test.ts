// @tests #1056 (F2 de #1060) — rangos de precio por canal contra PostgreSQL real:
// rutas reales de /api/precios, cruces, reutilizar en lugar de borrar, reactivar con
// validación, diario de versiones (usuario y fecha) y precio resuelto por canal.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { testPrisma, disconnect, uniqueId } from './setup'

const authUser: { id: string; role: string } = { id: 'user-f2', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: authUser })),
  requireRole: vi.fn(async () => ({ user: authUser })),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
// `revalidateTag` solo existe dentro de una petición de Next; aquí se llama a las rutas directamente.
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), revalidatePath: vi.fn(), unstable_cache: <T>(fn: T) => fn }))

const req = (body: unknown) => ({ json: async () => body, url: 'http://localhost/api/precios' }) as unknown as Request
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

let productoId = ''
let codigo = ''
const mensaje = (e: unknown): string => (typeof e === 'string' ? e : String((e as { message?: string } | undefined)?.message ?? ''))

async function productoNuevo(): Promise<string> {
  const c = `T${uniqueId('f2').replace(/-/g, '').slice(0, 10).toUpperCase()}`
  return (await testPrisma.producto.create({ data: { codigo: c, nombre: 'Paca prueba F2', unidad: 'paca', precioBase: 2800 } })).id
}

async function crear(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/precios/route')
  const res = await POST(req({ productoId, ...body }) as never)
  return { status: res.status, json: (await res.json()) as { tier?: { id: string }; error?: unknown } }
}
async function desactivar(id: string) {
  const { DELETE } = await import('@/app/api/precios/[id]/route')
  return (await DELETE(req({}) as never, ctx(id))).status
}
async function restaurar(id: string) {
  const { PATCH } = await import('@/app/api/precios/[id]/restore/route')
  const res = await PATCH(req({}) as never, ctx(id))
  return { status: res.status, json: (await res.json()) as { error?: unknown } }
}

beforeAll(async () => {
  codigo = `T${uniqueId('f2').replace(/-/g, '').slice(0, 10).toUpperCase()}`
  const p = await testPrisma.producto.create({
    data: { codigo, nombre: 'Paca prueba F2', unidad: 'paca', aplicaDomicilio: true, sobreCostoDomicilio: 200, precioBase: 2800 },
  })
  productoId = p.id
})
afterAll(async () => { await disconnect() })

describe('#1056 · rangos por canal (rutas reales)', () => {
  let punto13 = ''
  let dom13 = ''

  it('crea la matriz de #1060: 1–3 por canal y 4–9 / 10+ para ambos', async () => {
    const a = await crear({ canal: 'PUNTO', cantMin: 1, cantMax: 3, precio: 2800 })
    const b = await crear({ canal: 'DOMICILIO', cantMin: 1, cantMax: 3, precio: 3000 })
    const c = await crear({ cantMin: 4, cantMax: 9, precio: 2500 }) // canal por defecto = AMBOS
    const d = await crear({ canal: 'AMBOS', cantMin: 10, cantMax: null, precio: 2300 })
    expect([a.status, b.status, c.status, d.status]).toEqual([201, 201, 201, 201])
    punto13 = a.json.tier!.id
    dom13 = b.json.tier!.id
  })

  it('Punto y Domicilio con las mismas cantidades NO chocan (misma cantMin, canal distinto)', async () => {
    const filas = await testPrisma.precioVolumen.findMany({ where: { productoId, cantMin: 1 } })
    expect(filas.map((f) => f.canal).sort()).toEqual(['DOMICILIO', 'PUNTO'])
  })

  it('rechaza un rango que se cruza (3–5 Punto cruza 1–3 Punto y 4–9 Ambos)', async () => {
    const r = await crear({ canal: 'PUNTO', cantMin: 3, cantMax: 5, precio: 2600 })
    expect(r.status).toBe(409)
    expect(mensaje(r.json.error)).toMatch(/se cruza/i)
  })

  it('rechaza duplicar el mismo (canal, desde) activo', async () => {
    const r = await crear({ canal: 'PUNTO', cantMin: 1, cantMax: 2, precio: 2700 })
    expect(r.status).toBe(409)
  })

  it('el precio resuelto por canal sigue la matriz (límites 3/4 y 9/10)', async () => {
    const { resolverPrecio } = await import('@/lib/pricing')
    const { prisma } = await import('@/lib/prisma')
    const obtener = async (cant: number, canal: 'PUNTO' | 'DOMICILIO') =>
      (await resolverPrecio(codigo as never, cant, canal, null, null, prisma)).precio
    expect([await obtener(3, 'PUNTO'), await obtener(3, 'DOMICILIO')]).toEqual([2800, 3000])
    expect([await obtener(4, 'PUNTO'), await obtener(4, 'DOMICILIO')]).toEqual([2500, 2500])
    expect([await obtener(9, 'PUNTO'), await obtener(10, 'DOMICILIO')]).toEqual([2500, 2300])
  })

  it('desactivar no borra: la fila sigue y queda inactiva; las ventas de ese canal caen al precio base', async () => {
    expect(await desactivar(dom13)).toBe(200)
    const fila = await testPrisma.precioVolumen.findUnique({ where: { id: dom13 } })
    expect(fila?.activo).toBe(false)
    const { resolverPrecio } = await import('@/lib/pricing')
    const { prisma } = await import('@/lib/prisma')
    expect((await resolverPrecio(codigo as never, 2, 'DOMICILIO', null, null, prisma))).toEqual({ precio: 3000, origen: 'base' }) // 2800 base + 200 recargo
  })

  it('crear otro rango con el mismo (canal, desde) desactivado pide confirmar y, con force, REUTILIZA la fila (no se borra)', async () => {
    const sinForce = await crear({ canal: 'DOMICILIO', cantMin: 1, cantMax: 3, precio: 3100 })
    expect(sinForce.status).toBe(409)
    expect(mensaje(sinForce.json.error)).toMatch(/desactivado/i)
    const conForce = await crear({ canal: 'DOMICILIO', cantMin: 1, cantMax: 3, precio: 3100, force: true })
    expect(conForce.status).toBe(201)
    expect(conForce.json.tier!.id).toBe(dom13) // misma fila
    const fila = await testPrisma.precioVolumen.findUnique({ where: { id: dom13 } })
    expect({ activo: fila?.activo, precio: Number(fila?.precio) }).toEqual({ activo: true, precio: 3100 })
  })

  it('reactivar un rango que ya fue ocupado por otro activo se rechaza (antes no se revisaba)', async () => {
    expect(await desactivar(punto13)).toBe(200)
    // otro rango de Punto (2–3) toma parte de su lugar mientras estaba desactivado
    expect((await crear({ canal: 'PUNTO', cantMin: 2, cantMax: 3, precio: 2900 })).status).toBe(201)
    const r = await restaurar(punto13)
    expect(r.status).toBe(409)
    expect(mensaje(r.json.error)).toMatch(/no se puede reactivar/i)
  })

  it('dos altas simultáneas que se cruzan dejan UNA sola activa (bloqueo por producto)', async () => {
    productoId = await productoNuevo()
    const [x, y] = await Promise.all([
      crear({ canal: 'PUNTO', cantMin: 50, cantMax: 60, precio: 2000 }),
      crear({ canal: 'PUNTO', cantMin: 55, cantMax: 70, precio: 2001 }),
    ])
    expect([x.status, y.status].sort()).toEqual([201, 409])
  })
})

describe('#1056 · diario de versiones (trigger de la base)', () => {
  it('cada alta, cambio, desactivación y reactivación deja una versión con el usuario y la fecha', async () => {
    productoId = await productoNuevo()
    const { POST } = await import('@/app/api/precios/route')
    const nuevo = await crear({ canal: 'PUNTO', cantMin: 100, cantMax: null, precio: 1900 })
    const id = nuevo.json.tier!.id
    const cambio = await POST(req({ precioVolumenId: id, precio: 1950 }) as never)
    expect(cambio.status).toBe(200)
    expect(await desactivar(id)).toBe(200)
    expect((await restaurar(id)).status).toBe(200)

    const versiones = await testPrisma.precioVolumenVersion.findMany({ where: { precioVolumenId: id }, orderBy: { id: 'asc' } })
    expect(versiones.map((v) => v.origen)).toEqual(['ALTA', 'CAMBIO', 'DESACTIVACION', 'REACTIVACION'])
    expect(versiones.map((v) => Number(v.precio))).toEqual([1900, 1950, 1950, 1950])
    expect(versiones.every((v) => v.usuarioId === 'user-f2' && v.canal === 'PUNTO' && v.cantMin === 100)).toBe(true)
  })

  it('permite saber qué tarifa regía en un instante pasado', async () => {
    productoId = await productoNuevo()
    const nuevo = await crear({ canal: 'DOMICILIO', cantMin: 200, cantMax: null, precio: 1000 })
    const id = nuevo.json.tier!.id
    await new Promise((r) => setTimeout(r, 30))
    const entre = new Date()
    await new Promise((r) => setTimeout(r, 30))
    const { POST } = await import('@/app/api/precios/route')
    await POST(req({ precioVolumenId: id, precio: 1200 }) as never)
    const [antes] = await testPrisma.$queryRaw<{ precio: string }[]>`
      SELECT precio::text FROM "PrecioVolumenVersion" WHERE "precioVolumenId" = ${id} AND "registradoAt" <= ${entre}
      ORDER BY "registradoAt" DESC, id DESC LIMIT 1`
    const [ahora] = await testPrisma.$queryRaw<{ precio: string }[]>`
      SELECT precio::text FROM "PrecioVolumenVersion" WHERE "precioVolumenId" = ${id}
      ORDER BY "registradoAt" DESC, id DESC LIMIT 1`
    expect([antes.precio, ahora.precio]).toEqual(['1000.00', '1200.00'])
  })

  it('el diario no se puede editar ni borrar', async () => {
    await expect(testPrisma.$executeRaw`UPDATE "PrecioVolumenVersion" SET precio = 1 WHERE "productoId" = ${productoId}`).rejects.toThrow(/se conservan/)
    await expect(testPrisma.$executeRaw`DELETE FROM "PrecioVolumenVersion" WHERE "productoId" = ${productoId}`).rejects.toThrow(/se conservan/)
  })

  it('un cambio sin efecto (solo updatedAt) no genera versión', async () => {
    const f = await testPrisma.precioVolumen.findFirstOrThrow({ where: { productoId, activo: true } })
    const antes = await testPrisma.precioVolumenVersion.count({ where: { precioVolumenId: f.id } })
    await testPrisma.precioVolumen.update({ where: { id: f.id }, data: { precio: f.precio } })
    expect(await testPrisma.precioVolumenVersion.count({ where: { precioVolumenId: f.id } })).toBe(antes)
  })
})
