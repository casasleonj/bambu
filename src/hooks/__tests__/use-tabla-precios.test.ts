// @tests #1075 — el hook distingue cargando / lista / fallo y nunca inventa precios.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useTablaPrecios } from '../use-tabla-precios'
import type { Tier } from '@/components/pedido-form-unified/types'

const TABLA: Record<string, Tier[]> = { PACA_AGUA: [{ cantMin: 1, cantMax: 3, precio: 3000, canal: 'DOMICILIO' }] }
const json = (cuerpo: unknown) => Promise.resolve({ ok: true, json: async () => cuerpo })

afterEach(() => vi.unstubAllGlobals())

describe('useTablaPrecios', () => {
  it('empieza «cargando» y pasa a «lista» con la tabla', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ success: true, tabla: TABLA })))
    const { result } = renderHook(() => useTablaPrecios())
    expect(result.current.estado).toBe('cargando')
    await waitFor(() => expect(result.current.estado).toBe('lista'))
    expect(result.current.tabla).toEqual(TABLA)
  })

  it('un 403 (respuesta sin tabla) deja «fallo» y la tabla vacía', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ success: false, error: { message: 'No tiene permisos' } })))
    const { result } = renderHook(() => useTablaPrecios())
    await waitFor(() => expect(result.current.estado).toBe('fallo'))
    expect(result.current.tabla).toEqual({})
  })

  it('una tabla vacía cuenta como fallo (no hay precios que mostrar)', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ success: true, tabla: {} })))
    const { result } = renderHook(() => useTablaPrecios())
    await waitFor(() => expect(result.current.estado).toBe('fallo'))
  })

  it('un error de red deja «fallo»', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    const { result } = renderHook(() => useTablaPrecios())
    await waitFor(() => expect(result.current.estado).toBe('fallo'))
  })

  it('reintentar vuelve a «cargando» y, si carga, queda «lista»', async () => {
    const f = vi.fn()
      .mockImplementationOnce(() => json({ success: false }))
      .mockImplementation(() => json({ success: true, tabla: TABLA }))
    vi.stubGlobal('fetch', f)
    const { result } = renderHook(() => useTablaPrecios())
    await waitFor(() => expect(result.current.estado).toBe('fallo'))
    act(() => result.current.reintentar())
    expect(result.current.estado).toBe('cargando')
    await waitFor(() => expect(result.current.estado).toBe('lista'))
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('con una tabla ya cargada, un reintento fallido NO la pierde ni pasa a «fallo»', async () => {
    const f = vi.fn()
      .mockImplementationOnce(() => json({ success: true, tabla: TABLA }))
      .mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')))
    vi.stubGlobal('fetch', f)
    const { result } = renderHook(() => useTablaPrecios())
    await waitFor(() => expect(result.current.estado).toBe('lista'))
    act(() => result.current.reintentar())
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2))
    await act(async () => { await Promise.resolve() })
    expect(result.current.tabla).toEqual(TABLA)
    expect(result.current.estado).not.toBe('fallo')
  })

  it('actualizar reemplaza la tabla y deja «lista»', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ success: false })))
    const { result } = renderHook(() => useTablaPrecios())
    await waitFor(() => expect(result.current.estado).toBe('fallo'))
    act(() => result.current.actualizar(TABLA))
    expect(result.current.estado).toBe('lista')
    expect(result.current.tabla).toEqual(TABLA)
  })
})
