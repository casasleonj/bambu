/**
 * #353: el pedido de botellón «Domicilio con recogida». La oficina (ventas o administración) marca al crear o
 * editar el pedido que el repartidor recoge el botellón vacío donde el cliente; se llena en la planta y se
 * devuelve con este mismo pedido. Cobra el precio «Domicilio con recogida» del producto.
 */
import type { Canal } from '../types'
import { PRODUCTO_CON_RECOGIDA } from './pricing-algorithm.service'

export type CodigoRecogidaBotellon =
  | 'RECOGIDA_SOLO_DOMICILIO'
  | 'RECOGIDA_SIN_BOTELLON'
  | 'RECOGIDA_SIN_PRECIO'
  | 'RECOGIDA_YA_REGISTRADA'

export class RecogidaBotellonError extends Error {
  constructor(readonly code: CodigoRecogidaBotellon, message: string) {
    super(message)
    this.name = 'RecogidaBotellonError'
  }
}

/** Estado HTTP de cada rechazo: 409 cuando el hecho físico ya ocurrió; 422 cuando el pedido no es válido. */
export function estadoHttpRecogida(code: CodigoRecogidaBotellon): number {
  return code === 'RECOGIDA_YA_REGISTRADA' ? 409 : 422
}

/**
 * Valida una marca de recogida pedida. Sin marca no hay nada que validar.
 * `precioRecogida` es el precio «Domicilio con recogida» configurado del botellón (null/0 = no configurado).
 */
export function validarRecogidaBotellon(input: {
  recogerBotellon: boolean | undefined
  canal: Canal
  items: ReadonlyArray<{ producto: string; cantidad: number }>
  precioRecogida: number | null | undefined
}): void {
  if (!input.recogerBotellon) return
  if (input.canal !== 'DOMICILIO') {
    throw new RecogidaBotellonError('RECOGIDA_SOLO_DOMICILIO', 'La recogida del botellón solo aplica a pedidos a domicilio.')
  }
  if (!input.items.some((i) => i.producto === PRODUCTO_CON_RECOGIDA && i.cantidad > 0)) {
    throw new RecogidaBotellonError('RECOGIDA_SIN_BOTELLON', 'Marca la recogida solo si el pedido lleva botellón.')
  }
  if (!(typeof input.precioRecogida === 'number' && input.precioRecogida > 0)) {
    throw new RecogidaBotellonError(
      'RECOGIDA_SIN_PRECIO',
      'Falta el precio «Domicilio con recogida» del botellón en Productos. Configúralo para cobrar la recogida.',
    )
  }
}
