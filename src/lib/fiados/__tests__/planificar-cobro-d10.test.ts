// @tests #1060 D10 fase 3 — planificación del cron de cobro de fiados vencidos (lógica pura).
import { describe, it, expect } from 'vitest'
import { planificarCobroFiados } from '../planificar-cobro-d10'
import { DIA_MS } from '../cobro-semanal-d10'

const VENC = new Date('2026-11-24T12:00:00Z')
const dia = (n: number) => new Date(VENC.getTime() + n * DIA_MS)
const promesa = (pedidoId: string, saldoExigible = 100) => ({ pedidoId, vencimiento: VENC, saldoExigible })

describe('planificarCobroFiados', () => {
  it('día 7 sin tarea: crea la tarea', () => {
    expect(planificarCobroFiados([promesa('p1')], [], dia(7))).toEqual([
      { tipo: 'CREAR_TAREA', pedidoId: 'p1', vencimientoRef: VENC },
    ])
  })
  it('día 7 con tarea ya abierta: no crea otra (idempotente)', () => {
    expect(planificarCobroFiados([promesa('p1')], [{ pedidoId: 'p1', estado: 'ABIERTA' }], dia(8))).toEqual([])
  })
  it('día 14 con tarea abierta: escala', () => {
    expect(planificarCobroFiados([promesa('p1')], [{ pedidoId: 'p1', estado: 'ABIERTA' }], dia(14))).toEqual([
      { tipo: 'ESCALAR', pedidoId: 'p1' },
    ])
  })
  it('día 14 sin tarea: escala directamente (no se pierde el escalamiento)', () => {
    expect(planificarCobroFiados([promesa('p1')], [], dia(14))).toEqual([{ tipo: 'ESCALAR', pedidoId: 'p1' }])
  })
  it('ya escalada o cerrada: no vuelve a escalar', () => {
    expect(planificarCobroFiados([promesa('p1')], [{ pedidoId: 'p1', estado: 'ESCALADA' }], dia(20))).toEqual([])
    expect(planificarCobroFiados([promesa('p1')], [{ pedidoId: 'p1', estado: 'CERRADA' }], dia(20))).toEqual([])
  })
  it('vigente o vencida antes del día 7: no hace nada', () => {
    expect(planificarCobroFiados([promesa('p1')], [], dia(3))).toEqual([])
    expect(planificarCobroFiados([promesa('p1')], [], new Date(VENC.getTime() - 1))).toEqual([])
  })
  it('sin saldo exigible: no hace nada', () => {
    expect(planificarCobroFiados([promesa('p1', 0)], [], dia(10))).toEqual([])
  })
  it('varias promesas: cada una decide por separado', () => {
    const acciones = planificarCobroFiados(
      [promesa('a'), promesa('b'), promesa('c', 0)],
      [{ pedidoId: 'b', estado: 'ABIERTA' }],
      dia(14),
    )
    expect(acciones).toEqual([{ tipo: 'ESCALAR', pedidoId: 'a' }, { tipo: 'ESCALAR', pedidoId: 'b' }])
  })
})
