import { describe, expect, it } from 'vitest'
import { destinoArrastre } from './recorrido-arrastre'

describe('destinoArrastre', () => {
  const orden = ['san-jose', 'no-cargado', 'centro', 'estadio']
  it('usa posición global aunque existan barrios no cargados', () => {
    expect(destinoArrastre(orden, 'a', 'a', 'san-jose', 'centro')).toBe(3)
    expect(destinoArrastre(orden, 'a', 'a', 'estadio', 'san-jose')).toBe(1)
  })
  it.each([
    [null, 'a', 'san-jose', 'centro'],
    ['a', 'b', 'san-jose', 'centro'],
    ['a', 'a', 'san-jose', null],
    ['a', 'a', 'san-jose', 'san-jose'],
    ['a', 'a', 'desconocido', 'centro'],
    ['a', 'a', 'san-jose', 'venta-anonima'],
  ])('rechaza operación inválida %s %s %s %s', (inicio, contexto, origen, destino) => {
    expect(destinoArrastre(orden, inicio, contexto!, origen!, destino)).toBeNull()
  })
})
