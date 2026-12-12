import { describe, expect, it } from 'vitest'
import { saldoDeEntregasDelDia } from '../cierre-fiados-por-entrega'

const rango = { gte: new Date('2026-12-11T05:00:00Z'), lt: new Date('2026-12-12T05:00:00Z') }
const antes = new Date('2026-12-10T19:00:00Z')
const hoy = new Date('2026-12-11T14:10:00Z')
const hecho = (entregadoAt: Date, cantidad: number) => ({
  entregadoAt, valorEntregado: cantidad * 2300, lineas: [{ producto: 'PACA_AGUA', cantidad }],
})
const pedido = {
  estadoEntrega: 'ENTREGADO', entregadoAt: hoy, total: 46000, totalPagado: 0, saldo: 46000,
  items: [{ producto: 'PACA_AGUA', cantEntrega: 20, precio: 2300 }],
  entregasExigibles: [hecho(hoy, 20)],
}

describe('saldo de entregas de la jornada', () => {
  it('cuenta la entrega de hoy sin depender de cuándo se creó el pedido', () => {
    expect(saldoDeEntregasDelDia(pedido, rango)).toBe(46000)
    expect(saldoDeEntregasDelDia({ ...pedido, entregasExigibles: [] }, rango)).toBe(46000)
  })
  it('no suma un pedido programado sin entrega ni una entrega fuera del rango', () => {
    expect(saldoDeEntregasDelDia({ ...pedido, estadoEntrega: 'PENDIENTE', entregadoAt: null, entregasExigibles: [] }, rango)).toBe(0)
    expect(saldoDeEntregasDelDia({ ...pedido, entregadoAt: rango.lt, entregasExigibles: [hecho(rango.lt, 20)] }, rango)).toBe(0)
    expect(saldoDeEntregasDelDia({ ...pedido, entregadoAt: antes, entregasExigibles: [hecho(antes, 20)] }, rango)).toBe(0)
  })
  it('separa la parte entregada hoy de la deuda anterior y de lo que falta entregar', () => {
    const parcial = { ...pedido, estadoEntrega: 'PENDIENTE', entregadoAt: null,
      items: [{ producto: 'PACA_AGUA', cantEntrega: 10, precio: 2300 }],
      entregasExigibles: [hecho(antes, 4), hecho(hoy, 6)],
    }
    expect(saldoDeEntregasDelDia(parcial, rango)).toBe(13800)
    expect(saldoDeEntregasDelDia({ ...parcial, totalPagado: 11500, saldo: 34500 }, rango)).toBe(11500)
  })
  it('excluye anulados y conserva cero cuando la entrega está pagada', () => {
    expect(saldoDeEntregasDelDia({ ...pedido, estadoEntrega: 'ANULADO' }, rango)).toBe(0)
    expect(saldoDeEntregasDelDia({ ...pedido, totalPagado: 46000, saldo: 0 }, rango)).toBe(0)
  })
})
