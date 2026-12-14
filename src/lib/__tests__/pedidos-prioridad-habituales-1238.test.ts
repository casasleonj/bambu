// @tests lib/pedidos-prioridad-921 + lib/barrios/prioridad-gestion-barrio — #1238
// Decisión del PO (13-dic-2026): los pedidos habituales (origen RECURRENTE)
// tienen prioridad de entrega, justo después de los «ya toca» por hora prometida.
import { describe, it, expect } from 'vitest'
import { ordenarPrioridadPedidos } from '../pedidos-prioridad-921'
import { prioridadHabitualBarrio, claveGestionBarrio } from '../barrios/prioridad-gestion-barrio'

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

// QA en navegador de Ernei (14-dic-2026, .qa/pr-1239.md paso 6): en la vista por
// barrio el «ya toca» quedaba último. Ernei: «Sí, también por barrio».
describe('#1238 «ya toca» primero también dentro del barrio', () => {
  const ahoraQA = new Date('2026-12-14T12:00:00Z') // 07:00 Bogotá
  function b(id: string, created: string, opts: { hora?: string; origen?: string; fecha?: string; entregado?: boolean } = {}) {
    return {
      id, createdAt: new Date(created), saldo: 2000,
      estadoEntrega: opts.entregado ? 'ENTREGADO' : 'PENDIENTE',
      fechaEntrega: new Date(opts.fecha ?? '2026-12-14T00:00:00-05:00'),
      entregaNoAntesDe: opts.hora ?? null,
      origen: opts.origen ?? 'PEDIDO',
      items: [{ cantPedido: 10, cantEntrega: opts.entregado ? 10 : 0, cantRegaloPedido: 0, cantRegaloEntrega: 0 }],
    }
  }
  const orden = (xs: ReturnType<typeof b>[]) => [...xs]
    .map(x => ({ x, k: claveGestionBarrio(x, ahoraQA) }))
    .sort((a, c) => a.k.nivel - c.k.nivel || a.k.prioridad - c.k.prioridad ||
      a.x.createdAt.getTime() - c.x.createdAt.getTime() || a.x.id.localeCompare(c.x.id))
    .map(({ x }) => x.id)

  it('caso del QA: ya toca, luego habituales, luego normales (aunque los normales sean más viejos)', () => {
    expect(orden([
      b('normal-1', '2026-12-14T09:00:00Z'),
      b('normal-2', '2026-12-14T10:00:00Z'),
      b('habitual-1', '2026-12-14T11:00:00Z', { origen: 'RECURRENTE' }),
      b('habitual-2', '2026-12-14T11:01:00Z', { origen: 'RECURRENTE' }),
      b('ya-toca', '2026-12-14T11:30:00Z', { hora: '07:30' }),
    ])).toEqual(['ya-toca', 'habitual-1', 'habitual-2', 'normal-1', 'normal-2'])
  })

  it('un «ya toca» cuya fecha guardada lleva hora posterior a ahora no cae a «futuro»', () => {
    expect(claveGestionBarrio(b('x', '2026-12-14T11:00:00Z', { hora: '07:40', fecha: '2026-12-14T07:40:00-05:00' }), ahoraQA))
      .toEqual({ nivel: 0, prioridad: 0 })
  })

  it('con hora lejana o de otro día no se adelanta; entregado no cuenta como ya toca', () => {
    expect(claveGestionBarrio(b('tarde', '2026-12-14T11:00:00Z', { hora: '15:00' }), ahoraQA)).toEqual({ nivel: 0, prioridad: 2 })
    expect(claveGestionBarrio(b('manana', '2026-12-14T11:00:00Z', { hora: '07:30', fecha: '2026-12-15T00:00:00-05:00' }), ahoraQA))
      .toEqual({ nivel: 1, prioridad: 2 })
    expect(claveGestionBarrio(b('ent', '2026-12-14T11:00:00Z', { hora: '07:30', entregado: true }), ahoraQA))
      .toEqual({ nivel: 2, prioridad: 2 })
  })

  it('sin hora acordada el orden de #859 y el desempate del habitual no cambian', () => {
    expect(claveGestionBarrio(b('h', '2026-12-14T11:00:00Z', { origen: 'RECURRENTE' }), ahoraQA)).toEqual({ nivel: 0, prioridad: 1 })
    expect(claveGestionBarrio(b('n', '2026-12-14T11:00:00Z'), ahoraQA)).toEqual({ nivel: 0, prioridad: 2 })
  })
})
