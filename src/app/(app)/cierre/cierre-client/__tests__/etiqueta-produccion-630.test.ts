// @tests #630 F4B-2 — cómo se presenta en el pago del cierre una fila de producción con equipo.
import { describe, it, expect } from 'vitest'
import { etiquetaProduccion } from '../comisiones-repartidores'

describe('etiquetaProduccion (#630 F4B-2)', () => {
  it('sin equipo se ve como antes', () => {
    expect(etiquetaProduccion(undefined)).toBe('Sellador · comisión por lo producido')
  })
  it('sellador cuando reparte él', () => {
    expect(etiquetaProduccion({ papel: 'SELLADOR', oficinaPaga: false, selladorNombre: 'Pedro', companeros: ['Ana', 'Luis'] }))
      .toBe('Sellador · reparte él · con Ana y Luis')
  })
  it('sellador cuando paga la oficina: lo que queda', () => {
    expect(etiquetaProduccion({ papel: 'SELLADOR', oficinaPaga: true, selladorNombre: 'Pedro', companeros: ['Ana'] }))
      .toBe('Sellador · lo que queda del equipo · con Ana')
  })
  it('acompañante: no repite al sellador entre los compañeros', () => {
    expect(etiquetaProduccion({ papel: 'AYUDANTE', oficinaPaga: true, selladorNombre: 'Pedro', companeros: ['Pedro', 'Luis'] }))
      .toBe('Acompañó a Pedro · le paga la oficina · con Luis')
  })
})
