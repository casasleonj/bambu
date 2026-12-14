// @tests #1225 — un 4xx conserva el `code` y las `violaciones` que manda el servidor, para que la pantalla
// pueda mostrar el rechazo por precio mínimo en la línea (antes solo quedaba el texto del toast).
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/db/offline', () => ({
  offlineDb: { requestQueue: { add: vi.fn().mockResolvedValue(undefined), count: vi.fn().mockResolvedValue(0) } },
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const mockFetch = vi.fn()
global.fetch = mockFetch as unknown as typeof fetch

const { fetchResilient } = await import('@/lib/fetch-resilient')

const violaciones = [{ codigo: 'PACA_AGUA', cantidad: 2, precio: 2400, minimo: 2500, canal: 'DOMICILIO' }]

describe('#1225 · fetchResilient conserva el código del rechazo', () => {
  beforeEach(() => mockFetch.mockReset())

  it('422 PRECIO_BAJO_MINIMO: devuelve code y violaciones además del mensaje', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: async () => ({ success: false, error: { message: 'Hay precios por debajo del mínimo de venta.', code: 'PRECIO_BAJO_MINIMO', violaciones } }),
    })
    const result = await fetchResilient('/api/pedidos', { method: 'POST', body: {}, localEndpoint: 'crear-pedido' })
    expect(result.status).toBe('error')
    if (result.status !== 'error') return
    expect(result.statusCode).toBe(422)
    expect(result.error).toBe('Hay precios por debajo del mínimo de venta.')
    expect(result.code).toBe('PRECIO_BAJO_MINIMO')
    expect(result.violaciones).toEqual(violaciones)
  })

  it('un error sin code no agrega campos nuevos (los llamadores de siempre ven lo mismo)', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ success: false, error: { message: 'Cliente no existe' } }) })
    const result = await fetchResilient('/api/pedidos', { method: 'POST', body: {}, localEndpoint: 'crear-pedido' })
    expect(result).toEqual({ status: 'error', error: 'Cliente no existe', statusCode: 400 })
    expect(Object.keys(result).sort()).toEqual(['error', 'status', 'statusCode'])
  })
})
