// @tests #1056 — el tramo que se muestra en el detalle del pedido respeta el canal
import { describe, it, expect } from 'vitest'
import { resolverTramoVolumen, type TramoConfig } from '@/lib/tramo-volumen'

const TRAMOS: TramoConfig[] = [
  { cantMin: 1, cantMax: 3, precio: 2800, canal: 'PUNTO' },
  { cantMin: 1, cantMax: 3, precio: 3000, canal: 'DOMICILIO' },
  { cantMin: 4, cantMax: 9, precio: 2500, canal: 'AMBOS' },
]

describe('resolverTramoVolumen con canal', () => {
  it('Punto: el rango 1–3 de Punto coincide con su precio', () => {
    expect(resolverTramoVolumen(TRAMOS, 2, 2800, 0, 'PUNTO')).toEqual({ cantMin: 1, cantMax: 3 })
  })
  it('Domicilio: el rango 1–3 de Domicilio coincide con su precio', () => {
    expect(resolverTramoVolumen(TRAMOS, 2, 3000, 0, 'DOMICILIO')).toEqual({ cantMin: 1, cantMax: 3 })
  })
  it('un precio de otro canal no coincide (no muestra un rango que no es el real)', () => {
    expect(resolverTramoVolumen(TRAMOS, 2, 3000, 0, 'PUNTO')).toBeNull()
  })
  it('AMBOS sirve para los dos canales', () => {
    expect(resolverTramoVolumen(TRAMOS, 5, 2500, 0, 'PUNTO')).toEqual({ cantMin: 4, cantMax: 9 })
    expect(resolverTramoVolumen(TRAMOS, 5, 2500, 0, 'DOMICILIO')).toEqual({ cantMin: 4, cantMax: 9 })
  })
  it('sin canal y sin rangos con canal se comporta como antes', () => {
    expect(resolverTramoVolumen([{ cantMin: 1, cantMax: null, precio: 2000 }], 5, 2000)).toEqual({ cantMin: 1, cantMax: null })
  })
})
