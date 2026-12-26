/**
 * Precio mínimo de venta (D5 de #1060, aprobado por el PO).
 *
 * El mínimo bloquea precios de tabla y ajustes manuales sin excepción.
 * Se respetan los precios especiales del cliente y los ajustes manuales
 * autorizados por un ADMIN con permiso vigente de modificar precios.
 */

import type { Canal, PrecioTier } from '../types'
import { elegirTramo } from './pricing-algorithm.service'

export const CODIGO_PRECIO_BAJO_MINIMO = 'PRECIO_BAJO_MINIMO' as const

export type OrigenPrecio = 'manual' | 'cliente' | 'volumen' | 'base' | 'recogida'

export interface ItemParaMinimo {
  codigo: string
  cantidad: number
  precio: number
  origen: OrigenPrecio
}

export interface VioladorPrecioMinimo {
  codigo: string
  cantidad: number
  precio: number
  minimo: number
  canal: Canal
}

/** Mínimo del tramo que cubre la cantidad en ese canal; null si el tramo no tiene mínimo. */
export function minimoDelTramo(tiers: PrecioTier[], cantidad: number, canal: Canal): number | null {
  const tramo = elegirTramo(tiers, cantidad, canal)
  if (!tramo) return null
  return tramo.precioMinimo ?? null
}

/**
 * Devuelve las líneas que quedan por debajo del mínimo de su tramo. Lista vacía = se puede guardar.
 * `tiersByCode` es la tabla ya cargada (mismo origen que `resolverPreciosPedido`).
 */
export function encontrarViolacionesPrecioMinimo(
  items: ReadonlyArray<ItemParaMinimo>,
  canal: Canal,
  tiersByCode: Readonly<Record<string, PrecioTier[]>>,
  permiteManualValido = false,
): VioladorPrecioMinimo[] {
  const violaciones: VioladorPrecioMinimo[] = []
  for (const item of items) {
    if (item.cantidad <= 0) continue
    if (item.origen === 'cliente') continue
    if (permiteManualValido && item.origen === 'manual' && Number.isFinite(item.precio) && item.precio > 0) continue
    const tiers = tiersByCode[item.codigo] ?? []
    const minimo = minimoDelTramo(tiers, item.cantidad, canal)
    if (minimo === null) continue
    if (item.precio < minimo) {
      violaciones.push({ codigo: item.codigo, cantidad: item.cantidad, precio: item.precio, minimo, canal })
    }
  }
  return violaciones
}

/** Error de dominio: el pedido trae al menos una línea por debajo del mínimo de su tramo. */
export class PrecioBajoMinimoError extends Error {
  readonly violaciones: VioladorPrecioMinimo[]

  constructor(violaciones: VioladorPrecioMinimo[]) {
    super(CODIGO_PRECIO_BAJO_MINIMO)
    this.name = 'PrecioBajoMinimoError'
    this.violaciones = violaciones
  }
}
