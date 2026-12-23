// @tests #1264 (H1) — GET /api/cierre día CERRADO: la nota del sueldo se reconstruye en la RESPUESTA para
// ADMIN/CONTADOR (Cierre → Gastos del día), sin tocar el snapshot `reporte` guardado. Prisma y auxiliares aislados.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  findUniqueCierre: vi.fn(),
  findUniqueUser: vi.fn(),
  gastoFindMany: vi.fn(),
  nominaFindMany: vi.fn(),
}))

vi.mock('@/lib/auth-check', () => ({ requireAuth: h.auth, requireRole: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  cierreDia: { findUnique: (...a: unknown[]) => h.findUniqueCierre(...a) },
  user: { findUnique: (...a: unknown[]) => h.findUniqueUser(...a) },
  gasto: { findMany: (...a: unknown[]) => h.gastoFindMany(...a) },
  nomina: { findMany: (...a: unknown[]) => h.nominaFindMany(...a) },
  pedido: { findMany: vi.fn(async () => []) },
  embarque: { findMany: vi.fn(async () => []) },
  pago: { findMany: vi.fn(async () => []), aggregate: vi.fn(async () => ({ _count: 0, _sum: { monto: 0 } })) },
} }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))
vi.mock('@/lib/gastos-correcciones', () => ({ leerNovedadesGastosCierre: vi.fn(async () => undefined) }))
vi.mock('@/lib/comision-pagada', () => ({
  leerPagosComisionCaja: vi.fn(async () => ({ pagos: [], efectivo: 0, sinFechaVerificada: 0 })),
  leerCorreccionesPosterioresAlCierre: vi.fn(async () => []),
}))
vi.mock('@/lib/cierre-gastos-retroactivos', () => ({ leerGastosRetroactivosCierre: vi.fn(async () => []) }))
vi.mock('@/lib/cobros-post-cierre', () => ({ leerCobrosPostCierre: vi.fn(async () => ({ filas: [], total: 0 })) }))
vi.mock('@/lib/fiado-al-corte-dia', () => ({ resumirFiadoDeDiaPasado: vi.fn(async () => null) }))
vi.mock('@/lib/reporte-jefes', () => ({
  validarConteosReporte: vi.fn(), faltaObjetoConteos: vi.fn(), CODIGO_PANTALLA_DESACTUALIZADA: 'X', MENSAJE_PANTALLA_DESACTUALIZADA: 'X',
  construirReporteJefes: vi.fn(() => ({ secciones: [] })),
  cierreGuardadoDesdeFila: vi.fn((fila: unknown) => fila),
}))

import { GET } from '@/app/api/cierre/route'

const fecha = '2026-12-18'
const reporteGuardado = {
  _version: '2.3',
  gastosDelDia: [
    { id: 'g1', categoria: 'NOMINA', descripcion: 'Pago nómina - QA', monto: 100000, fecha: `${fecha}T12:00:00.000Z` },
    { id: 'g-rev', categoria: 'OTRO', descripcion: 'Reversión nómina anulada - QA', monto: -100000, fecha: `${fecha}T13:00:00.000Z` },
    { categoria: 'OTRO', descripcion: 'Gasto histórico sin id', monto: 200, fecha: `${fecha}T14:00:00.000Z` },
  ],
  gastosPorCategoria: [],
  totalGastos: 0,
}

function pedir() { return new NextRequest(`http://localhost/api/cierre?fecha=${fecha}`) }
const como = (role: string) => h.auth.mockResolvedValue({ user: { id: 'u1', role } })

beforeEach(() => {
  vi.clearAllMocks()
  h.findUniqueCierre.mockResolvedValue({
    fecha: new Date(`${fecha}T05:00:00.000Z`), reporte: reporteGuardado, horaCierre: new Date(`${fecha}T22:00:00.000Z`),
    createdAt: new Date(`${fecha}T22:00:00.000Z`), observacion: null, numPedidos: 0, totalVentas: 0, cobrado: 0, fiado: 0,
    efectivo: 0, transferencia: 0, nequi: 0, daviplata: 0, bono: 0, gastos: 0, baseDia: 0, salarios: 0, comisiones: 0, netoCaja: 0,
  })
  h.findUniqueUser.mockResolvedValue({ rol: 'ADMIN', activo: true })
  h.gastoFindMany.mockImplementation(async ({ where }: { where: { nominaId?: unknown; id?: { in?: string[] } } }) => {
    // Primera consulta: referencias de gastos del snapshot. Otras: postCierre / retroactivos vacíos.
    if (where?.nominaId && where.id?.in) {
      return where.id.in.includes('g1') ? [{ id: 'g1', nominaId: 'n1' }] : []
    }
    return []
  })
  h.nominaFindMany.mockImplementation(async ({ where }: { where: { id?: { in?: string[] } } }) => {
    if (where?.id?.in?.includes('n1')) return [{ id: 'n1', observacion: 'Nota interna de sueldo QA' }]
    return []
  })
})

describe('#1264 · GET /api/cierre CERRADO reconstruye nota de sueldo en Gastos', () => {
  it('ADMIN recibe gastosDelDia con nominaId y observacionesNomina; la reversión no la recibe', async () => {
    como('ADMIN')
    const res = await GET(pedir())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('CERRADO')
    const gastos = body.cierre.gastosDelDia as Array<{ id?: string; nominaId?: string; descripcion?: string }>
    expect(gastos.find((g) => g.id === 'g1')?.nominaId).toBe('n1')
    expect(gastos.find((g) => g.id === 'g-rev')?.nominaId).toBeUndefined()
    expect(body.cierre.observacionesNomina).toEqual([{ nominaId: 'n1', observacion: 'Nota interna de sueldo QA' }])
    // La fila legada sin `id` sigue visible en la respuesta y no entra al lookup de referencia.
    expect(gastos).toHaveLength(3)
    expect(gastos.some((g) => g.descripcion === 'Gasto histórico sin id')).toBe(true)
    // El snapshot guardado no se reescribe (nunca update/upsert sobre CierreDia).
    expect((reporteGuardado.gastosDelDia[0] as { nominaId?: string }).nominaId).toBeUndefined()
  })

  it('CONTADOR también la ve', async () => {
    como('CONTADOR')
    const body = await (await GET(pedir())).json()
    expect(body.cierre.observacionesNomina).toHaveLength(1)
  })

  it('ASISTENTE no recibe observacionesNomina ni la referencia en el gasto', async () => {
    como('ASISTENTE')
    const body = await (await GET(pedir())).json()
    expect(body.cierre.observacionesNomina).toBeUndefined()
    const gastos = body.cierre.gastosDelDia as Array<{ id?: string; nominaId?: string; descripcion?: string }>
    expect(gastos.find((g) => g.id === 'g1')?.nominaId).toBeUndefined()
    expect(gastos).toHaveLength(3)
    expect(gastos.some((g) => g.descripcion === 'Gasto histórico sin id')).toBe(true)
  })

  it('cierre histórico sin lista de gastos en el snapshot conserva su forma y no consulta nóminas', async () => {
    como('ADMIN')
    h.findUniqueCierre.mockResolvedValue({
      fecha: new Date(`${fecha}T05:00:00.000Z`), reporte: { _version: '1.0', gastosPorCategoria: [{ categoria: 'OTRO', cantidad: 1, total: 100 }] },
      horaCierre: new Date(`${fecha}T22:00:00.000Z`), createdAt: new Date(`${fecha}T22:00:00.000Z`), observacion: null,
      numPedidos: 0, totalVentas: 0, cobrado: 0, fiado: 0, efectivo: 0, transferencia: 0, nequi: 0, daviplata: 0, bono: 0,
      gastos: 100, baseDia: 0, salarios: 0, comisiones: 0, netoCaja: 0,
    })
    const body = await (await GET(pedir())).json()
    expect(body.cierre.gastosDelDia).toBeUndefined()
    expect(body.cierre.observacionesNomina).toBeUndefined()
    expect(h.nominaFindMany).not.toHaveBeenCalled()
  })
})
