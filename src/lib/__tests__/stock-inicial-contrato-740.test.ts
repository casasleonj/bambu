// @tests #740 — la comparación del inicial es pura: no toca base, así que se prueba en milisegundos.
// Estos casos fijan las decisiones que el handler da por ciertas (qué cuenta como diferencia, qué no).
import { describe, it, expect } from 'vitest'
import {
  diferenciasDeStockInicial, exigirStockInicialVigente, StockInicialCambioError,
} from '@/lib/stock-inicial-contrato'

const vigente = { stockIniAgua: 130, stockIniHielo: 40, stockIniBotellon: 20 }

describe('#740 · diferenciasDeStockInicial', () => {
  it('sin declaración (cliente antiguo) no hay diferencias que exigir', () => {
    expect(diferenciasDeStockInicial(undefined, vigente)).toEqual([])
  })

  it('un valor igual no es diferencia', () => {
    expect(diferenciasDeStockInicial({ stockIniAgua: 130, stockIniHielo: 40 }, vigente)).toEqual([])
  })

  it('detecta solo el producto que cambió, con antes y ahora', () => {
    expect(diferenciasDeStockInicial({ stockIniAgua: 100, stockIniHielo: 40 }, vigente)).toEqual([
      { producto: 'agua', antes: 100, ahora: 130 },
    ])
  })

  it('un campo ausente NO es una diferencia (no se inventa un cero)', () => {
    // Cliente anterior a #618: no manda botellones. No debe reportarse como «cambió 0 → 20».
    expect(diferenciasDeStockInicial({ stockIniAgua: 130, stockIniHielo: 40 }, vigente)).toEqual([])
  })

  it('reporta los tres productos cuando los tres cambiaron', () => {
    const d = diferenciasDeStockInicial({ stockIniAgua: 1, stockIniHielo: 2, stockIniBotellon: 3 }, vigente)
    expect(d.map(x => x.producto)).toEqual(['agua', 'hielo', 'botellon'])
  })
})

describe('#740 · exigirStockInicialVigente', () => {
  it('no lanza cuando el declarado es el vigente', () => {
    expect(() => exigirStockInicialVigente({ stockIniAgua: 130, stockIniHielo: 40, stockIniBotellon: 20 }, vigente)).not.toThrow()
  })

  it('no lanza cuando no hay nada declarado (compatibilidad con clientes antiguos)', () => {
    expect(() => exigirStockInicialVigente(undefined, vigente)).not.toThrow()
  })

  it('lanza StockInicialCambioError con código estable y antes/ahora por producto', () => {
    try {
      exigirStockInicialVigente({ stockIniAgua: 100, stockIniHielo: 40 }, vigente)
      expect.unreachable('debía lanzar')
    } catch (e) {
      expect(e).toBeInstanceOf(StockInicialCambioError)
      const err = e as StockInicialCambioError
      expect(err.code).toBe('STOCK_INICIAL_CAMBIO')
      expect(err.impacto.antes.stockIniAgua).toBe(100)
      expect(err.impacto.ahora.stockIniAgua).toBe(130)
      expect(err.impacto.productos).toEqual([{ producto: 'agua', antes: 100, ahora: 130 }])
    }
  })

  it('el cero es un valor, no «sin dato»: 0 contra 130 sí es un cambio', () => {
    expect(() => exigirStockInicialVigente({ stockIniAgua: 0 }, vigente)).toThrow(StockInicialCambioError)
  })
})
