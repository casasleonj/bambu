// @tests #1029 (hallazgo B) — un cobro revertido libera lo que había cubierto: el cobro que lo reemplaza
// recupera la misma entrega (cartera si era de otro día), no queda como sobrante «venta del día».
import { describe, it, expect } from 'vitest'
import { clasificarCobrosDePedido, type PedidoParaClasificar } from '../cobro-clasificacion'

// Bogotá = UTC-5. Horas en UTC con el equivalente local en el comentario.
const d = (iso: string) => new Date(iso)
const pedidoAyer = (p: Partial<PedidoParaClasificar> = {}): PedidoParaClasificar => ({
  fecha: d('2026-12-05T14:00:00Z'), estadoEntrega: 'ENTREGADO', total: 23000, entregadoAt: null,
  porciones: [{ id: 'e1', entregadoAt: d('2026-12-05T15:00:00Z'), valor: 23000 }], // entregado ayer 10:00
  ...p,
})
const una = (r: ReturnType<typeof clasificarCobrosDePedido>, id: string) => {
  const c = r.get(id)
  if (!c) throw new Error(`sin clasificación para ${id}`)
  return c
}

describe('#1029 clasificación con cobros corregidos', () => {
  it('caso del issue: efectivo revertido (NO_RECIBIDO) y reemplazo Nequi = cartera, no venta del día', () => {
    const r = clasificarCobrosDePedido(
      pedidoAyer(),
      [
        { id: 'efectivo', at: d('2026-12-06T15:00:00Z'), monto: 23000 }, // hoy 10:00
        { id: 'nequi', at: d('2026-12-06T17:00:00Z'), monto: 23000 },    // hoy 12:00
      ],
      [{ cobroId: 'efectivo', at: d('2026-12-06T16:00:00Z'), monto: 23000 }], // revertido hoy 11:00
    )
    // El original conserva su clasificación (la corrección llega a la caja como ajuste aparte).
    expect(una(r, 'efectivo')).toMatchObject({ ventaDiaCentavos: 0, carteraCentavos: 2300000 })
    expect(una(r, 'nequi')).toMatchObject({ ventaDiaCentavos: 0, carteraCentavos: 2300000 })
  })

  it('sin la corrección, el segundo cobro sigue siendo sobrante de la jornada (comportamiento #796 intacto)', () => {
    const r = clasificarCobrosDePedido(pedidoAyer(), [
      { id: 'efectivo', at: d('2026-12-06T15:00:00Z'), monto: 23000 },
      { id: 'nequi', at: d('2026-12-06T17:00:00Z'), monto: 23000 },
    ])
    expect(una(r, 'nequi')).toMatchObject({ ventaDiaCentavos: 2300000, carteraCentavos: 0 })
  })

  it('corrección parcial (MONTO): solo se libera lo revertido', () => {
    const r = clasificarCobrosDePedido(
      pedidoAyer(),
      [
        { id: 'a', at: d('2026-12-06T15:00:00Z'), monto: 23000 },
        { id: 'b', at: d('2026-12-06T17:00:00Z'), monto: 10000 },
      ],
      [{ cobroId: 'a', at: d('2026-12-06T16:00:00Z'), monto: 5000 }],
    )
    expect(una(r, 'b')).toMatchObject({ carteraCentavos: 500000, ventaDiaCentavos: 500000 })
  })

  it('una corrección posterior al cobro de reemplazo no reclasifica lo ya cobrado', () => {
    const r = clasificarCobrosDePedido(
      pedidoAyer(),
      [
        { id: 'a', at: d('2026-12-06T15:00:00Z'), monto: 23000 },
        { id: 'b', at: d('2026-12-06T17:00:00Z'), monto: 23000 },
      ],
      [{ cobroId: 'a', at: d('2026-12-06T18:00:00Z'), monto: 23000 }], // revertido después de b
    )
    expect(una(r, 'b')).toMatchObject({ ventaDiaCentavos: 2300000, carteraCentavos: 0 })
  })

  it('libera primero la entrega más reciente que cubrió el cobro revertido', () => {
    const r = clasificarCobrosDePedido(
      pedidoAyer({
        total: 30000,
        porciones: [
          { id: 'vieja', entregadoAt: d('2026-12-04T15:00:00Z'), valor: 10000 }, // anteayer
          { id: 'hoy', entregadoAt: d('2026-12-06T14:00:00Z'), valor: 20000 },   // hoy 09:00
        ],
      }),
      [
        { id: 'a', at: d('2026-12-06T15:00:00Z'), monto: 30000 },
        { id: 'b', at: d('2026-12-06T17:00:00Z'), monto: 20000 },
      ],
      [{ cobroId: 'a', at: d('2026-12-06T16:00:00Z'), monto: 20000 }],
    )
    expect(una(r, 'a')).toMatchObject({ carteraCentavos: 1000000, ventaDiaCentavos: 2000000 })
    expect(una(r, 'b')).toMatchObject({ carteraCentavos: 0, ventaDiaCentavos: 2000000 })
  })

  it('un cobro corregido que había sido anticipo reduce el crédito y no libera entregas ajenas', () => {
    const r = clasificarCobrosDePedido(
      pedidoAyer({ porciones: [{ id: 'e', entregadoAt: d('2026-12-06T20:00:00Z'), valor: 23000 }] }), // entrega hoy 15:00
      [
        { id: 'anticipo', at: d('2026-12-05T15:00:00Z'), monto: 23000 },   // ayer, antes de la entrega
        { id: 'despues', at: d('2026-12-07T15:00:00Z'), monto: 23000 },    // mañana
      ],
      [{ cobroId: 'anticipo', at: d('2026-12-05T16:00:00Z'), monto: 23000 }], // revertido ayer
    )
    // Sin crédito vivo, el cobro de mañana recupera la entrega de hoy: cartera.
    expect(una(r, 'despues')).toMatchObject({ carteraCentavos: 2300000, ventaDiaCentavos: 0 })
  })

  it('una corrección de un cobro desconocido se ignora sin romper la clasificación', () => {
    const r = clasificarCobrosDePedido(
      pedidoAyer(),
      [{ id: 'a', at: d('2026-12-06T15:00:00Z'), monto: 23000 }],
      [{ cobroId: 'otro', at: d('2026-12-06T16:00:00Z'), monto: 23000 }],
    )
    expect(una(r, 'a')).toMatchObject({ carteraCentavos: 2300000 })
  })
})
