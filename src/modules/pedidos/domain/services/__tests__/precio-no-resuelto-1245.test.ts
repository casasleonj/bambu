// @tests #1245 — unidades cobradas sin precio resuelto.
import { describe, expect, it } from 'vitest'
import { productosSinPrecio, exigirPreciosResueltos, PrecioNoResueltoError, describirProductosSinPrecio, mensajePrecioNoResuelto } from '../precio-no-resuelto.service'

describe('#1245 · precio no resuelto', () => {
  it('señala la línea cobrada con precio 0 y deja pasar las demás', () => {
    expect(productosSinPrecio([
      { codigo: 'PACA_AGUA', cantidad: 10, precio: 2800 },
      { codigo: 'BOLSA_HIELO', cantidad: 5, precio: 0 },
    ])).toEqual(['BOLSA_HIELO'])
  })

  it('cantidad 0 no cuenta (renglón vacío o solo regalo)', () => {
    expect(productosSinPrecio([{ codigo: 'BOLSA_HIELO', cantidad: 0, precio: 0 }])).toEqual([])
  })

  it('precio negativo o no numérico también es «sin precio»; sin repetir', () => {
    expect(productosSinPrecio([
      { codigo: 'A', cantidad: 1, precio: -1 },
      { codigo: 'B', cantidad: 1, precio: Number.NaN },
      { codigo: 'A', cantidad: 2, precio: 0 },
    ])).toEqual(['A', 'B'])
  })

  it('exigir lanza el error con los productos', () => {
    expect(() => exigirPreciosResueltos([{ codigo: 'PACA_AGUA', cantidad: 1, precio: 1 }])).not.toThrow()
    try {
      exigirPreciosResueltos([{ codigo: 'BOLSA_HIELO', cantidad: 1, precio: 0 }])
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(PrecioNoResueltoError)
      expect((e as PrecioNoResueltoError).productos).toEqual(['BOLSA_HIELO'])
    }
  })

  it('describe con nombres, en singular y plural', () => {
    expect(describirProductosSinPrecio(['BOLSA_HIELO'], { BOLSA_HIELO: 'Bolsa de hielo' })).toBe('Bolsa de hielo no tiene precio configurado')
    expect(describirProductosSinPrecio(['A', 'B', 'C'])).toBe('A, B y C no tienen precio configurado')
  })

  it('mensaje de pedido y de venta libre, como en las maquetas', () => {
    expect(mensajePrecioNoResuelto(['BOLSA_HIELO'], { BOLSA_HIELO: 'Bolsa de hielo' }, 'pedido'))
      .toBe('Bolsa de hielo no tiene precio configurado, por eso el pedido no se puede guardar. Configura su precio en Productos o quítalo del pedido.')
    expect(mensajePrecioNoResuelto(['A', 'B'], {}, 'pedido')).toContain('o quítalos del pedido.')
    expect(mensajePrecioNoResuelto(['BOLSA_HIELO'], { BOLSA_HIELO: 'Bolsa de hielo' }, 'venta'))
      .toBe('No se guardó la venta: Bolsa de hielo no tiene precio configurado. Avisa en la oficina para que le pongan precio y vuelve a guardarla.')
  })
})
