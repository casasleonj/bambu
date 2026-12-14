// @tests lib/pedidos-prioridad-921 + lib/barrios/prioridad-gestion-barrio — #1238
// Decisión del PO (13-dic-2026): los pedidos habituales (origen RECURRENTE)
// tienen prioridad de entrega, justo después de los «ya toca» por hora prometida.
import { describe, it, expect } from 'vitest'
import { ordenarPrioridadPedidos } from '../pedidos-prioridad-921'
import { prioridadHabitualBarrio } from '../barrios/prioridad-gestion-barrio'

const ahora = new Date('2026-11-20T14:30:00Z') // 09:30 Bogotá
function p(id: string, created: string, opts: { pago?: number; hora?: string | null; fecha?: string; origen?: string; entregado?: number } = {}) {
  const pago = opts.pago ?? 0
  const entregado = opts.entregado ?? 0
  return {
    id, createdAt: new Date(created), total: 1000, totalPagado: pago, confirmado: pago, saldo: 1000 - pago,
    fechaEntrega: new Date(`${opts.fecha ?? '2026-11-20'}T08:00:00-05:00`), entregaNoAntesDe: opts.hora ?? null,
    estadoEntrega: entregado === 10 ? 'ENTREGADO' : 'PENDIENTE',
    origen: opts.origen ?? 'MANUAL',
    items: [{ cantPedido: 10, cantEntrega: entregado, cantRegaloPedido: 0, cantRegaloEntrega: 0 }],
  }
}
const ids = (x: ReturnType<typeof p>[]) => ordenarPrioridadPedidos(x, ahora).map(v => v.id)

describe('#1238 habituales con prioridad de entrega (lista y Para hoy)', () => {
  it('el habitual va después de los «ya toca» y antes de pagados, anticipos y el resto', () => {
    expect(ids([
      p('sin', '2026-11-20T11:00:00Z'),
      p('pagado', '2026-11-20T11:30:00Z', { pago: 1000 }),
      p('anticipo', '2026-11-20T12:00:00Z', { pago: 100 }),
      p('habitual', '2026-11-20T14:00:00Z', { origen: 'RECURRENTE' }),
      p('urgente', '2026-11-20T14:20:00Z', { hora: '10:00' }),
    ])).toEqual(['urgente', 'habitual', 'pagado', 'anticipo', 'sin'])
  })

  it('un habitual programado para otro día no adelanta a los pendientes de hoy', () => {
    expect(ids([
      p('habitual-manana', '2026-11-19T12:00:00Z', { origen: 'RECURRENTE', fecha: '2026-11-21', hora: '09:00' }),
      p('hoy', '2026-11-20T12:00:00Z'),
    ])).toEqual(['hoy', 'habitual-manana'])
  })

  it('un habitual ya entregado no gana prioridad', () => {
    expect(ids([
      p('habitual-entregado', '2026-11-20T10:00:00Z', { origen: 'RECURRENTE', entregado: 10 }),
      p('pendiente', '2026-11-20T12:00:00Z'),
    ])).toEqual(['pendiente', 'habitual-entregado'])
  })

  it('entre habituales se conserva el orden de llegada', () => {
    expect(ids([
      p('hab-nuevo', '2026-11-20T13:00:00Z', { origen: 'RECURRENTE' }),
      p('hab-viejo', '2026-11-20T11:00:00Z', { origen: 'RECURRENTE' }),
    ])).toEqual(['hab-viejo', 'hab-nuevo'])
  })

  it('sin origen (consultas que no lo traen) el orden queda como antes', () => {
    const sinOrigen = [p('b', '2026-11-20T13:00:00Z'), p('a', '2026-11-20T12:00:00Z', { pago: 1000 })]
      .map(({ origen: _origen, ...resto }) => resto)
    expect(ordenarPrioridadPedidos(sinOrigen, ahora).map(v => v.id)).toEqual(['a', 'b'])
  })
})

describe('#1238 habituales primero dentro del barrio', () => {
  const base = {
    estadoEntrega: 'PENDIENTE', saldo: 2000, fechaEntrega: null as Date | null,
    items: [{ cantPedido: 10, cantEntrega: 0, cantRegaloPedido: 0, cantRegaloEntrega: 0 }],
  }

  it('un habitual pendiente exigible va antes que otro pendiente', () => {
    expect(prioridadHabitualBarrio({ ...base, origen: 'RECURRENTE' }, ahora)).toBe(0)
    expect(prioridadHabitualBarrio({ ...base, origen: 'MANUAL' }, ahora)).toBe(1)
  })

  it('no aplica a habituales entregados, anulados o programados para otro día', () => {
    const entregado = { ...base, estadoEntrega: 'ENTREGADO', items: [{ ...base.items[0], cantEntrega: 10 }] }
    expect(prioridadHabitualBarrio({ ...entregado, origen: 'RECURRENTE' }, ahora)).toBe(1)
    expect(prioridadHabitualBarrio({ ...base, estadoEntrega: 'ANULADO', origen: 'RECURRENTE' }, ahora)).toBe(1)
    expect(prioridadHabitualBarrio({ ...base, fechaEntrega: new Date('2026-11-22T13:00:00Z'), origen: 'RECURRENTE' }, ahora)).toBe(1)
  })
})
