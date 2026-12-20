// @tests #1252 — al editar, una línea sin cambio se muestra (y se proyecta) con el precio que el pedido
// ya tiene guardado; cualquier otra, con el de hoy. Misma regla que `ActualizarPedidoUseCase`.
import { describe, it, expect } from 'vitest'
import { guardadasPorProducto, precioGuardadoVigente } from '../pedido-edicion-items'

const hielo = { producto: 'BOLSA_HIELO', cantidad: 1, precio: 500, precioOrigen: 'volumen' }
const manual = { producto: 'BOTELLON', cantidad: 2, precio: 9000, precioOrigen: 'manual' }

describe('#1252 · precioGuardadoVigente', () => {
  it('línea sin cambio → precio y origen guardados', () => {
    expect(precioGuardadoVigente(hielo, { cantidad: 1 })).toEqual({ precio: 500, precioOrigen: 'volumen' })
  })
  it('precio a mano repetido → se conserva el guardado', () => {
    expect(precioGuardadoVigente(manual, { cantidad: 2, precioManual: 9000 })).toEqual({ precio: 9000, precioOrigen: 'manual' })
  })
  it.each([
    ['otra cantidad', hielo, { cantidad: 2 }],
    ['precio a mano nuevo sobre línea de tabla', hielo, { cantidad: 1, precioManual: 450 }],
    ['otro precio a mano', manual, { cantidad: 2, precioManual: 8000 }],
    ['línea nueva', undefined, { cantidad: 1 }],
  ])('%s → null (se cobra al precio de hoy)', (_n, guardada, solicitada) => {
    expect(precioGuardadoVigente(guardada, solicitada)).toBeNull()
  })
  it('precio guardado no numérico → null (no se inventa un importe)', () => {
    expect(precioGuardadoVigente({ ...hielo, precio: Number.NaN }, { cantidad: 1 })).toBeNull()
  })
  it('volver a la cantidad original → otra vez el guardado', () => {
    expect(precioGuardadoVigente(hielo, { cantidad: 3 })).toBeNull()
    expect(precioGuardadoVigente(hielo, { cantidad: 1 })?.precio).toBe(500)
  })
  it('guardadasPorProducto indexa por código y tolera undefined', () => {
    expect(guardadasPorProducto(undefined).size).toBe(0)
    expect(guardadasPorProducto([hielo, manual]).get('BOTELLON')).toBe(manual)
  })
})
