/**
 * #1245: líneas del formulario de pedido cuyo producto no tiene precio configurado. Es la misma
 * regla del servidor (`productosSinPrecio`): una cantidad cobrada con precio ≤ 0 no se guarda.
 * Solo cuenta el precio que devolvió `/api/precios/resolver`; mientras no llega no se marca nada
 * (el servidor valida igual). Al editar, una línea vieja que no cambia se guarda tal cual en el
 * servidor (`lineaSinCambio`), así que la pantalla tampoco la bloquea.
 */

import { lineaSinCambio } from '@/lib/pedido-edicion-items'
import { productosSinPrecio } from '@/modules/pedidos/domain/services/precio-no-resuelto.service'

export interface LineaSinPrecioFormulario {
  codigo: string
  cantidad: number
  /** Precio que devolvió el servidor para la línea; `undefined` si todavía no llegó. */
  precioResuelto?: number
  /** Precio escrito a mano, si lo hay. */
  precioManual?: number
}

export function lineasSinPrecioFormulario(p: {
  lineas: ReadonlyArray<LineaSinPrecioFormulario>
  /** Solo al editar: cantidad y precio a mano con que estaba guardada cada línea. */
  iniciales?: Readonly<Record<string, { cantidad: number; precioManual?: number }>>
}): string[] {
  const revisables = p.lineas.filter((l) => {
    if (l.precioResuelto === undefined || (l.precioManual ?? 0) > 0) return false
    if (!p.iniciales) return true
    const inicial = p.iniciales[l.codigo]
    const previo = inicial
      ? { cantidad: inicial.cantidad, precio: inicial.precioManual ?? 0, precioOrigen: inicial.precioManual !== undefined ? 'manual' : 'base' }
      : undefined
    return !lineaSinCambio(previo, { cantidad: l.cantidad, precioManual: l.precioManual })
  })
  return productosSinPrecio(revisables.map((l) => ({ codigo: l.codigo, cantidad: l.cantidad, precio: l.precioResuelto ?? 0 })))
}
