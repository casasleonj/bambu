// @tests #1075 — la referencia de precio del espacio de pedido nunca usa precios de respaldo inventados.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useItemPricing } from '../use-item-pricing'

const CONFIGS = {
  success: true,
  productos: [
    { codigo: 'PACA_AGUA', nombre: 'Paca', aplicaDomicilio: true, sobreCostoDomicilio: 200, precioBase: 2800 },
    { codigo: 'BOTELLON', nombre: 'Botellón', aplicaDomicilio: false, sobreCostoDomicilio: 0, precioBase: 7500 },
  ],
}
const TABLA = { success: true, tabla: { PACA_AGUA: [{ cantMin: 1, cantMax: 3, precio: 3000, precioMinimo: null, canal: 'DOMICILIO' }] } }

function simular(tabla: unknown) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    json: async () => (url.includes('/api/precios/tabla') ? tabla : CONFIGS),
  })))
}
afterEach(() => vi.unstubAllGlobals())

describe('useItemPricing · precioBaseFor sin respaldo (#1075)', () => {
  it('sin tabla (403): 0, no un precio de respaldo', async () => {
    simular({ success: false })
    const { result } = renderHook(() => useItemPricing())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.precioBaseFor('PACA_AGUA', 'DOMICILIO')).toBe(0)
    expect(result.current.precioBaseFor('BOTELLON', 'PUNTO')).toBe(0)
  })

  it('con tabla: el tramo del canal; sin tramo, el precio base del producto (+ recargo de domicilio si aplica)', async () => {
    simular(TABLA)
    const { result } = renderHook(() => useItemPricing())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.precioBaseFor('PACA_AGUA', 'DOMICILIO')).toBe(3000) // tramo: ya es final
    expect(result.current.precioBaseFor('PACA_AGUA', 'PUNTO')).toBe(2800) // sin tramo de Punto: base
    expect(result.current.precioBaseFor('BOTELLON', 'DOMICILIO')).toBe(7500) // base, sin recargo (no aplica)
    expect(result.current.precioBaseFor('NO_EXISTE', 'PUNTO')).toBe(0)
  })
})
