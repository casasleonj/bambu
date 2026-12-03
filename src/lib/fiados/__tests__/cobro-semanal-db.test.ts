// @tests #1060 D10 fase 4 — sincronizarTareasCobro y armarCobroSemanal
import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/entregas-exigibles-db', () => ({
  leerExigibles: vi.fn(async (_db: unknown, where: { id: { in: string[] } }) => new Map(where.id.in.map(id => [id, id === 'pagado' ? 0 : 50000]))),
}))

import { sincronizarTareasCobro } from '../cobro-semanal-db'
import { armarCobroSemanal } from '../cobro-semanal-lista'

const ahora = new Date('2026-12-03T12:00:00Z')
const hace = (d: number) => new Date(ahora.getTime() - d * 86400000)

function db(pedidos: Array<{ id: string; promesaPagoFecha: Date; entregadoPorId: string | null }>, existentes: Array<{ pedidoId: string; estado: string }> = []) {
  const upsert = vi.fn(async (_a: { where: { pedidoId: string }; create?: object; update?: object }) => ({}))
  return { upsert, db: { pedido: { findMany: vi.fn(async () => pedidos) }, tareaCobroFiado: { findMany: vi.fn(async () => existentes), upsert } } as never }
}

describe('sincronizarTareasCobro', () => {
  it('crea al día 7, escala al 14 y no toca lo vigente, lo cobrado ni lo ya escalado', async () => {
    const x = db([
      { id: 'vigente', promesaPagoFecha: hace(3), entregadoPorId: null },
      { id: 'dia7', promesaPagoFecha: hace(8), entregadoPorId: 'w1' },
      { id: 'dia15', promesaPagoFecha: hace(15), entregadoPorId: null },
      { id: 'pagado', promesaPagoFecha: hace(20), entregadoPorId: null },
      { id: 'yaEscalado', promesaPagoFecha: hace(30), entregadoPorId: null },
    ], [{ pedidoId: 'dia15', estado: 'ABIERTA' }, { pedidoId: 'yaEscalado', estado: 'ESCALADA' }])
    expect(await sincronizarTareasCobro(x.db, ahora)).toEqual({ creadas: 1, escaladas: 1 })
    expect(x.upsert).toHaveBeenCalledTimes(2)
    expect(x.upsert.mock.calls[0][0]).toMatchObject({ where: { pedidoId: 'dia7' }, create: { duenoTrabajadorId: 'w1' } })
    expect(x.upsert.mock.calls[1][0]).toMatchObject({ where: { pedidoId: 'dia15' }, update: { estado: 'ESCALADA' } })
  })
  it('sin promesas vencidas no escribe', async () => {
    const x = db([])
    expect(await sincronizarTareasCobro(x.db, ahora)).toEqual({ creadas: 0, escaladas: 0 })
    expect(x.upsert).not.toHaveBeenCalled()
  })
})

describe('armarCobroSemanal', () => {
  const fila = (id: string, dias: number, estado = 'ABIERTA') => ({ estado, vencimientoRef: hace(dias), avisadaAt: null, escaladaAt: null,
    dueno: null, pedido: { id, numero: 1, cliente: { nombre: 'Ana', apellido: null } } })
  it('omite lo ya cobrado y ordena por antigüedad', () => {
    const r = armarCobroSemanal([fila('a', 8), fila('pagado', 9), fila('b', 20, 'ESCALADA')], new Map([['a', 10], ['pagado', 0], ['b', 30]]), ahora)
    expect(r.map(x => x.pedidoId)).toEqual(['b', 'a'])
    expect(r[0]).toMatchObject({ escalada: true, dias: 20, dueno: null })
  })
})
