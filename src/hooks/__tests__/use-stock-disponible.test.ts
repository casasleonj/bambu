// @tests evaluarStockCarga — evaluación pura de una carga contra el stock del día
import { describe, it, expect } from 'vitest'
import { evaluarStockCarga, unidadesDeStockPlanta, type StockDisponible } from '../use-stock-disponible'

const stock: StockDisponible = {
  PACA_AGUA: 50,
  PACA_HIELO: 20,
  BOTELLON: 10,
  BOLSA_AGUA: 30,
  BOLSA_HIELO: 30,
}

describe('evaluarStockCarga', () => {
  it('sin stock cargado devuelve todo en cero/neutro', () => {
    const r = evaluarStockCarga(null, { PACA_AGUA: 5 })
    expect(r).toEqual({
      hayStockInsuficiente: false,
      status: null,
      productosConDeficit: [],
      requiereMotivo: false,
    })
  })

  it('carga dentro del stock → suficiente, sin déficit', () => {
    const r = evaluarStockCarga(stock, { PACA_AGUA: 10, PACA_HIELO: 5 })
    expect(r.hayStockInsuficiente).toBe(false)
    expect(r.productosConDeficit).toEqual([])
    expect(r.status?.nivel).toBe('suficiente')
  })

  it('detecta el producto que supera su stock', () => {
    const r = evaluarStockCarga(stock, { PACA_AGUA: 60 }) // stock 50
    expect(r.hayStockInsuficiente).toBe(true)
    expect(r.productosConDeficit).toEqual(['PACA_AGUA'])
  })

  it('déficit ≤ 10 NO exige motivo; > 10 SÍ', () => {
    expect(evaluarStockCarga(stock, { PACA_AGUA: 58 }).requiereMotivo).toBe(false) // +8
    expect(evaluarStockCarga(stock, { PACA_AGUA: 61 }).requiereMotivo).toBe(true) // +11
  })

  it('ignora productos con stock 0 en el conteo de déficit', () => {
    // (Antes usaba el botellón; desde #353 su stock no se revisa, así que el ejemplo es el hielo.)
    const sinHielo: StockDisponible = { ...stock, PACA_HIELO: 0 }
    const r = evaluarStockCarga(sinHielo, { PACA_HIELO: 5 })
    expect(r.productosConDeficit).toEqual([]) // max 0 → no cuenta como déficit
    expect(r.hayStockInsuficiente).toBe(true) // pero sí es insuficiente
  })

  it('semáforo: ajustado entre 80% y 100%, insuficiente > 100%', () => {
    // pacas disponibles = 50 + 20 = 70 (el botellón es del cliente, #353)
    expect(evaluarStockCarga(stock, { PACA_AGUA: 70 }).status?.nivel).toBe('ajustado') // 100%
    expect(evaluarStockCarga(stock, { PACA_AGUA: 85 }).status?.nivel).toBe('insuficiente') // 121%
  })

  it('#353 el botellón es del cliente: su stock negativo no pide confirmar stock físico ni cuenta en el semáforo', () => {
    const conBotellonNegativo: StockDisponible = { ...stock, BOTELLON: -2 }
    const r = evaluarStockCarga(conBotellonNegativo, { PACA_AGUA: 10, BOTELLON: 2 })
    expect(r.hayStockInsuficiente).toBe(false)
    expect(r.productosConDeficit).toEqual([])
    expect(r.status?.nivel).toBe('suficiente') // 10 de 70 pacas
  })

  it('#353 las unidades comprometidas del stock de planta no cuentan el botellón del cliente', () => {
    expect(unidadesDeStockPlanta({ PACA_AGUA: 5, BOTELLON: 2 })).toBe(5)
    expect(unidadesDeStockPlanta({ PACA_AGUA: 5, PACA_HIELO: 1, BOLSA_AGUA: 3 })).toBe(9)
    expect(unidadesDeStockPlanta({})).toBe(0)
  })
})
