import { importeLineaEditable } from '@/lib/precio-formato'
import { tramosDelCanal } from '@/lib/precios-rangos'
import type { Tier } from '@/components/pedido-form-unified/types'
import type { DraftItem } from './types'

interface ProductoConfig {
  codigo: string
  aplicaDomicilio: boolean
  sobreCostoDomicilio: number
}

/**
 * Precio unitario de REFERENCIA de una línea con la tabla general del canal (#1104).
 * Sirve mientras no hay precio exacto (sin comprador elegido, o sin conexión): el precio
 * por volumen es final y ya incluye el domicilio (#493). Solo cuentan los rangos del canal
 * (o `AMBOS`): con tramos por canal (#1056) el primero que coincide podía ser el del otro canal.
 * No conoce precios especiales de cliente/negocio. Devuelve `null` si no hay tabla.
 */
export function precioUnitarioReferencia(
  item: Pick<DraftItem, 'producto' | 'cantidad' | 'precioManual'>,
  canal: 'PUNTO' | 'DOMICILIO',
  tabla: Record<string, Tier[]>,
): number | null {
  if (item.precioManual && item.precioManual > 0) return item.precioManual
  const tiers = tramosDelCanal(tabla[item.producto], canal)
  if (tiers.length === 0) return null
  const tramo = tiers.find((t) => item.cantidad >= t.cantMin && (t.cantMax == null || item.cantidad <= t.cantMax)) ?? tiers[0]
  return tramo.precio
}

/**
 * Total ESTIMADO para trabajar sin conexión (B-20, #347). NO es autoritativo:
 * sin red no hay preview del servidor, así que se usa la tabla de precios que
 * el workspace ya cargó al abrirse (tramos por cantidad; el precio por volumen ya incluye el domicilio, #493).
 * No conoce precios especiales de cliente/negocio. Al sincronizar, el servidor
 * recalcula todo; si cambia el total, el saldo o el excedente se ajustan ahí.
 *
 * Devuelve `null` si la tabla no se alcanzó a cargar (no se inventan precios
 * con valores por defecto que pueden estar desactualizados).
 */
export function estimarTotalOffline(
  items: DraftItem[],
  canal: 'PUNTO' | 'DOMICILIO',
  tabla: Record<string, Tier[]>,
  _configs: ProductoConfig[],
  /** #1252: al editar, precio guardado de una línea sin cambio (manda sobre la tabla); `null` = usar la tabla. */
  precioFijo?: (item: DraftItem) => number | null,
): number | null {
  const conCantidad = items.filter((i) => i.cantidad > 0)
  if (conCantidad.length === 0) return null
  let total = 0
  for (const item of conCantidad) {
    // El precio por volumen es final: ya incluye el domicilio (#493).
    const unitario = precioFijo?.(item) ?? precioUnitarioReferencia(item, canal, tabla)
    if (unitario === null) return null
    const linea = importeLineaEditable(unitario, item.cantidad)
    if (!Number.isFinite(linea)) return null
    total += Math.round(linea * 100)
  }
  return total / 100
}
