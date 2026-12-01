// @tests #1075 — el hook distingue cargando / lista / fallo y nunca inventa precios.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { useTablaPrecios, precargarTablaPrecios, reiniciarTablaPreciosEnMemoria } from '../use-tabla-precios'
import type { Tier } from '@/components/pedido-form-unified/types'

const TABLA: Record<string, Tier[]> = { PACA_AGUA: [{ cantMin: 1, cantMax: 3, precio: 3000, canal: 'DOMICILIO' }] }
const json = (cuerpo: unknown) => Promise.resolve({ ok: true, json: async () => cuerpo })

beforeEach(() => reiniciarTablaPreciosEnMemoria())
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

  it('con la tabla ya precargada, el formulario nace «lista» (sin esperar la red) y la renueva en segundo plano', async () => {
    const f = vi.fn(() => json({ success: true, tabla: TABLA }))
    vi.stubGlobal('fetch', f)
    await precargarTablaPrecios()
    expect(f).toHaveBeenCalledTimes(1)
    const { result } = renderHook(() => useTablaPrecios())
    expect(result.current.estado).toBe('lista') // desde el primer render
    expect(result.current.tabla).toEqual(TABLA)
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2)) // revalidación silenciosa
    expect(result.current.estado).toBe('lista')
  })

  it('una precarga fallida no deja nada en memoria: el formulario empieza «cargando»', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ success: false })))
    expect(await precargarTablaPrecios()).toBeNull()
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const { result } = renderHook(() => useTablaPrecios())
    expect(result.current.estado).toBe('cargando')
  })

  it('con la tabla precargada y la red caída después, el formulario sigue «lista»', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ success: true, tabla: TABLA })))
    await precargarTablaPrecios()
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    const { result } = renderHook(() => useTablaPrecios())
    await act(async () => { await Promise.resolve() })
    expect(result.current.estado).toBe('lista')
    expect(result.current.tabla).toEqual(TABLA)
  })

  it('varias precargas a la vez hacen UNA sola petición', async () => {
    const f = vi.fn(() => json({ success: true, tabla: TABLA }))
    vi.stubGlobal('fetch', f)
    await Promise.all([precargarTablaPrecios(), precargarTablaPrecios(), precargarTablaPrecios()])
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('en memoria solo quedan los tramos: el umbral antifraude (precioMinimo) no se conserva', async () => {
    const conUmbral = { PACA_AGUA: [{ cantMin: 1, cantMax: 3, precio: 3000, precioMinimo: 2000, canal: 'DOMICILIO' }] }
    vi.stubGlobal('fetch', vi.fn(() => json({ success: true, tabla: conUmbral })))
    const guardada = await precargarTablaPrecios()
    expect(JSON.stringify(guardada)).not.toContain('precioMinimo')
    expect(guardada?.PACA_AGUA[0].precio).toBe(3000)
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
