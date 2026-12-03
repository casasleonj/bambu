// #1144 · El cierre y el Dashboard deben leer la MISMA fuente para «entregado en la
// fecha»: cantidad efectivamente entregada × precio aplicado a esa entrega, sin
// importar cuándo se creó el pedido ni cuándo se pagó.
//
// Antes el cierre agrupaba por `Pedido.fecha`: un pedido de 20 pacas creado el lunes
// con 10 entregadas el lunes y 10 el martes ponía sus $46.000 el lunes. El Dashboard
// ponía $23.000. De ahí la brecha de $198.600 de la auditoría del 2-dic.
//
// Estos tests fijan la regla sobre la lógica pura; la lectura de datos del Dashboard
// (`leerVentasEntregadasDia`) es la única fuente y ya está cubierta en
// `integration/unidades-entregadas-dia-650.test.ts`.
import { describe, expect, it } from 'vitest'
import { valorEntregadoPedidoCentavos } from '@/lib/valor-entregado-pedido'
import { resumirVentasCierre } from '@/lib/cierre-totales'

const PACA = 2300 // $2.300

describe('#1144 · el dinero va por fecha de entrega, igual que el Dashboard', () => {
  it('un parcial entrega el valor de lo que salió, no el total del pedido', () => {
    // 20 pedidas, 10 entregadas → $23.000, nunca $46.000.
    const parcial = { total: 20 * PACA, estadoEntrega: 'PARCIAL',
      items: [{ cantEntrega: 10, precio: PACA }] }
    expect(valorEntregadoPedidoCentavos(parcial)).toBe(10 * PACA * 100)
    expect(valorEntregadoPedidoCentavos(parcial)).not.toBe(20 * PACA * 100)
  })

  it('dos entregas del mismo pedido en días distintos suman lo mismo que el total', () => {
    // El total del mes sigue cuadrando: $23.000 el lunes + $23.000 el martes = $46.000.
    const lunes = valorEntregadoPedidoCentavos({
      total: 20 * PACA, estadoEntrega: 'PARCIAL', items: [{ cantEntrega: 10, precio: PACA }],
    })
    const martes = valorEntregadoPedidoCentavos({
      total: 20 * PACA, estadoEntrega: 'ENTREGADO', items: [{ cantEntrega: 20, precio: PACA }],
    }) - lunes
    expect(lunes + martes).toBe(20 * PACA * 100)
    expect(lunes).toBe(martes) // 10 y 10, no 20 y 0
  })

  it('ni el anulado ni el cancelado suman, aunque tengan cantidades entregadas', () => {
    for (const estadoEntrega of ['ANULADO', 'CANCELADO']) {
      expect(valorEntregadoPedidoCentavos({
        total: 20 * PACA, estadoEntrega, items: [{ cantEntrega: 20, precio: PACA }],
      })).toBe(0)
    }
  })

  it('un pedido sin entregar no es venta del día', () => {
    expect(valorEntregadoPedidoCentavos({
      total: 20 * PACA, estadoEntrega: 'PENDIENTE', items: [{ cantEntrega: 0, precio: PACA }],
    })).toBe(0)
  })
})

describe('#1144 · las notas de crédito no se restan dos veces', () => {
  const inicio = new Date('2026-12-08T05:00:00Z')

  it('una nota de un pedido de otro día ya no se resta de las ventas de hoy', () => {
    // Al mover la base a «entregado hoy», esa entrega nunca entró en las ventas de hoy;
    // restar su nota descontaría una venta que no se contó. El cierre pasa `[]` cuando
    // usa la fuente del Dashboard, y entonces `notasCreditoVentasAnteriores` es 0.
    const sinNotas = resumirVentasCierre(
      [{ total: PACA * 10, estadoEntrega: 'ENTREGADO', items: [{ cantEntrega: 10, precio: PACA }] }],
      [],
      inicio,
    )
    expect(sinNotas.notasCreditoVentasAnteriores).toBe(0)
    expect(sinNotas.totalVentas).toBe(10 * PACA)
  })

  it('con la base antigua (fecha de pedido) la nota sí restaba', () => {
    // Documenta el comportamiento anterior para que el cambio no sea silencioso.
    const conNotas = resumirVentasCierre(
      [{ total: PACA * 10, estadoEntrega: 'ENTREGADO', items: [{ cantEntrega: 10, precio: PACA }] }],
      [{ monto: 1000, pedido: { fecha: new Date('2026-12-01T17:00:00Z') } }],
      inicio,
    )
    expect(conNotas.notasCreditoVentasAnteriores).toBe(1000)
    expect(conNotas.totalVentas).toBe(10 * PACA - 1000)
  })
})
