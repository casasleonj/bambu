// @tests #353 + #1252 — al editar, marcar o quitar la recogida cambia el precio del botellón aunque la
// línea no cambie (así lo guarda ActualizarPedidoUseCase). La pantalla y la vista previa no deben
// mostrar el precio guardado en ese caso.
import { describe, it, expect } from 'vitest'
import { precioGuardadoVigente } from '../pedido-edicion-items'

const botellon = { producto: 'BOTELLON', cantidad: 1, precio: 8500, precioOrigen: 'volumen' }

describe('precioGuardadoVigente con cambio de recogida (#353)', () => {
  it('sin cambio de recogida, el botellón sin cambio conserva el guardado', () => {
    expect(precioGuardadoVigente(botellon, { cantidad: 1 }, { recogidaCambia: false })).toEqual({ precio: 8500, precioOrigen: 'volumen' })
  })
  it('si cambia la recogida, el botellón va al precio de hoy', () => {
    expect(precioGuardadoVigente(botellon, { cantidad: 1 }, { recogidaCambia: true })).toBeNull()
    expect(precioGuardadoVigente({ ...botellon, precio: 10000, precioOrigen: 'recogida' }, { cantidad: 1 }, { recogidaCambia: true })).toBeNull()
  })
  it('un precio a mano o especial del cliente no cambia con la recogida', () => {
    expect(precioGuardadoVigente({ ...botellon, precio: 9000, precioOrigen: 'manual' }, { cantidad: 1, precioManual: 9000 }, { recogidaCambia: true })?.precio).toBe(9000)
    expect(precioGuardadoVigente({ ...botellon, precio: 8000, precioOrigen: 'cliente' }, { cantidad: 1 }, { recogidaCambia: true })?.precio).toBe(8000)
  })
  it('otros productos no se ven afectados por la recogida', () => {
    expect(precioGuardadoVigente({ producto: 'PACA_AGUA', cantidad: 2, precio: 3000, precioOrigen: 'volumen' }, { cantidad: 2 }, { recogidaCambia: true })?.precio).toBe(3000)
  })
})
