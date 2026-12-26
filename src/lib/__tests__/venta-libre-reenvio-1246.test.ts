// @tests #1246 (H-PREC-144) — diferencias entre un reenvío de venta libre y la venta ya guardada.
import { describe, expect, it } from 'vitest'
import { diferenciasReenvioVentaLibre } from '@/lib/venta-libre-reenvio'

const guardado = (producto: string, cantPedido: number, precio: number | string, precioOrigen = 'volumen') => ({ producto, cantPedido, precio, precioOrigen })

describe('#1246 · diferencias de un reenvío de venta libre', () => {
  it('mismo contenido: sin diferencias (también con el Decimal como texto)', () => {
    expect(diferenciasReenvioVentaLibre(
      [{ producto: 'PACA_AGUA', cantidad: 2, precioManual: 2800 }, { producto: 'BOLSA_HIELO', cantidad: 5 }],
      [guardado('PACA_AGUA', 2, '2800.000000', 'manual'), guardado('BOLSA_HIELO', 5, 500)],
    )).toEqual([])
  })

  it('otro precio a mano: se señala', () => {
    expect(diferenciasReenvioVentaLibre([{ producto: 'PACA_AGUA', cantidad: 2, precioManual: 900 }], [guardado('PACA_AGUA', 2, 2800, 'manual')]))
      .toEqual(['PACA_AGUA: precio a mano guardado 2800, reenviado 900'])
  })

  it('otra cantidad: se señala', () => {
    expect(diferenciasReenvioVentaLibre([{ producto: 'PACA_AGUA', cantidad: 3 }], [guardado('PACA_AGUA', 2, 2800)]))
      .toEqual(['PACA_AGUA: cantidad guardada 2, reenviada 3'])
  })

  it('precio a mano agregado o quitado en el reenvío: se señala', () => {
    expect(diferenciasReenvioVentaLibre([{ producto: 'PACA_AGUA', cantidad: 2, precioManual: 1 }], [guardado('PACA_AGUA', 2, 2800)]))
      .toEqual(['PACA_AGUA: precio a mano guardado sin precio a mano, reenviado 1'])
    expect(diferenciasReenvioVentaLibre([{ producto: 'PACA_AGUA', cantidad: 2 }], [guardado('PACA_AGUA', 2, 2800, 'manual')]))
      .toEqual(['PACA_AGUA: precio a mano guardado 2800, reenviado sin precio a mano'])
  })

  it('producto de más o de menos: se señala; los renglones en cero no cuentan', () => {
    expect(diferenciasReenvioVentaLibre(
      [{ producto: 'PACA_AGUA', cantidad: 2 }, { producto: 'BOLSA_AGUA', cantidad: 4 }, { producto: 'PACA_HIELO', cantidad: 0 }],
      [guardado('PACA_AGUA', 2, 2800), guardado('BOLSA_HIELO', 1, 500)],
    )).toEqual(['BOLSA_AGUA: en el reenvío y ausente en lo guardado', 'BOLSA_HIELO: guardado y ausente en el reenvío'])
  })

  it('el precio de tabla puede cambiar entre envíos sin que sea diferencia (solo cuenta el precio a mano)', () => {
    expect(diferenciasReenvioVentaLibre([{ producto: 'PACA_AGUA', cantidad: 2 }], [guardado('PACA_AGUA', 2, 2600)])).toEqual([])
  })
})
