import { importeLinea, sumarPreciosUnitarios } from '@/shared/domain/unit-price'
/**
 * Pricing Algorithm Domain Service.
 *
 * Pure price resolution logic. No database access.
 * Receives pre-loaded data (tiers, product configs, client overrides) and computes final prices.
 *
 * This is the extracted business logic from `lib/pricing.ts` with all Prisma queries removed.
 */

import type { ProductCode } from '@/shared/domain'
import type { Canal } from '../types'
import type { ItemPedidoResuelto, PrecioTier } from '../types'

export interface ProductoConfig {
  aplicaDomicilio: boolean
  sobreCostoDomicilio: number
  precioBase: number
  /** #353: precio final «Domicilio con recogida» (botellón). null/0 = el producto no ofrece recogida. */
  precioRecogidaDomicilio?: number | null
}

/** #353: único producto que se recoge donde el cliente y vuelve lleno con el mismo pedido. */
export const PRODUCTO_CON_RECOGIDA = 'BOTELLON'

/**
 * #353: precio «Domicilio con recogida». Aplica solo a domicilio, al botellón, con la recogida pedida por la
 * oficina y si el producto la tiene configurada. No pisa un precio escrito a mano ni el especial del cliente.
 */
function precioConRecogida(
  codigo: string,
  canal: Canal,
  recogerBotellon: boolean | undefined,
  origen: ItemPedidoResuelto['origen'],
  config: ProductoConfig | undefined,
): number | null {
  if (!recogerBotellon || canal !== 'DOMICILIO' || codigo !== PRODUCTO_CON_RECOGIDA) return null
  if (origen === 'manual' || origen === 'cliente') return null
  const p = config?.precioRecogidaDomicilio
  return typeof p === 'number' && p > 0 ? p : null
}

/**
 * #353 (para #1315): el precio unitario más alto al que se vende un producto, en cualquier canal o modalidad:
 * el rango más caro, el precio base (con su recargo de domicilio si aplica) y, en el botellón, el precio con
 * recogida. 0 si no hay datos.
 */
export function precioUnitarioMasAlto(tiers: ReadonlyArray<PrecioTier>, config: ProductoConfig | undefined): number {
  const candidatos: number[] = tiers.map((t) => t.precio)
  if (config) {
    // El precio base solo se cobra en el canal que no tiene un rango que lo cubra (ver resolverPreciosPedido).
    if (config.precioBase > 0) {
      if (!elegirTramo([...tiers], 1, 'PUNTO')) candidatos.push(config.precioBase)
      if (!elegirTramo([...tiers], 1, 'DOMICILIO')) {
        candidatos.push(config.aplicaDomicilio ? sumarPreciosUnitarios(config.precioBase, config.sobreCostoDomicilio) : config.precioBase)
      }
    }
    if (typeof config.precioRecogidaDomicilio === 'number' && config.precioRecogidaDomicilio > 0) candidatos.push(config.precioRecogidaDomicilio)
  }
  return candidatos.reduce((max, p) => (p > max ? p : max), 0)
}

export interface PricingContext {
  items: Array<{ codigo: ProductCode; cantidad: number; precioManual?: number }>
  canal: Canal
  clienteOverrides: Record<string, number> | null
  tiersByCode: Record<string, PrecioTier[]>
  productosByCode: Record<string, ProductoConfig>
  /** #353: la oficina pidió recoger el botellón donde el cliente (solo domicilio). */
  recogerBotellon?: boolean
}

/**
 * Parses special prices JSON into a per-channel map.
 * Supports format: {"DOMICILIO":{"PACA_AGUA":6000},"PUNTO":{...}}
 * And legacy: {"PACA_AGUA":6000} → applied to both channels.
 */
export function parsePreciosEspeciales(
  json: string | null | undefined,
): Record<Canal, Record<string, number>> {
  const empty: Record<Canal, Record<string, number>> = { DOMICILIO: {}, PUNTO: {} }
  if (!json) return empty

  try {
    const parsed = JSON.parse(json)
    if (parsed.DOMICILIO || parsed.PUNTO) {
      return {
        DOMICILIO: parsed.DOMICILIO || {},
        PUNTO: parsed.PUNTO || {},
      }
    }
    return { DOMICILIO: { ...parsed }, PUNTO: { ...parsed } }
  } catch {
    return empty
  }
}

/**
 * Elige el rango que cubre la cantidad para un canal (#1056). Solo cuentan los rangos
 * del canal y los `AMBOS`. Gana el de mayor `cantMin`; a igualdad, el del canal
 * específico. La aplicación impide que se solapen, así que en datos válidos hay uno solo.
 */
export function elegirTramo(tiers: PrecioTier[], cantidad: number, canal: Canal): PrecioTier | null {
  let mejor: PrecioTier | null = null
  for (const t of tiers) {
    const canalTramo = t.canal ?? 'AMBOS'
    if (canalTramo !== 'AMBOS' && canalTramo !== canal) continue
    if (t.cantMin > cantidad || (t.cantMax !== null && t.cantMax < cantidad)) continue
    if (
      !mejor ||
      t.cantMin > mejor.cantMin ||
      (t.cantMin === mejor.cantMin && canalTramo !== 'AMBOS' && (mejor.canal ?? 'AMBOS') === 'AMBOS')
    ) {
      mejor = t
    }
  }
  return mejor
}

/**
 * Resolve prices for all products in a pedido using pre-loaded data.
 */
export function resolverPreciosPedido(ctx: PricingContext): ItemPedidoResuelto[] {
  const { items, canal, clienteOverrides, tiersByCode, productosByCode, recogerBotellon } = ctx

  const results: ItemPedidoResuelto[] = []

  for (const item of items) {
    if (item.cantidad <= 0) continue

    let precio = 0
    let origen: ItemPedidoResuelto['origen'] = 'base'

    // 1. Manual price
    if (item.precioManual && item.precioManual > 0) {
      precio = item.precioManual
      origen = 'manual'
    }
    // 2. Client override
    else if (clienteOverrides) {
      const parsed = parsePreciosEspeciales(
        typeof clienteOverrides === 'string' ? clienteOverrides : JSON.stringify(clienteOverrides),
      )
      const channelOverride = parsed[canal]?.[item.codigo]
      if (channelOverride && channelOverride > 0) {
        precio = channelOverride
        origen = 'cliente'
      }
    }

    // 3. Volume tier
    if (precio === 0 && tiersByCode[item.codigo]) {
      const bestTier = elegirTramo(tiersByCode[item.codigo], item.cantidad, canal)
      if (bestTier) {
        precio = bestTier.precio
        origen = 'volumen'
      }
    }

    // 4. Fallback to base price
    if (precio === 0) {
      const prodConfig = productosByCode[item.codigo]
      if (prodConfig?.precioBase && prodConfig.precioBase > 0) {
        precio = prodConfig.precioBase
        origen = 'base'
      }
    }

    // 5. Recargo de domicilio: solo sobre el precio base. Manual, especial y
    //    volumen son finales y ya incluyen el domicilio (#493).
    if (canal === 'DOMICILIO' && precio > 0 && origen === 'base') {
      const prodConfig = productosByCode[item.codigo]
      if (prodConfig?.aplicaDomicilio) {
        precio = sumarPreciosUnitarios(precio, prodConfig.sobreCostoDomicilio)
      }
    }

    // 6. #353: domicilio con recogida del botellón (precio final, reemplaza al de domicilio).
    const conRecogida = precioConRecogida(item.codigo, canal, recogerBotellon, origen, productosByCode[item.codigo])
    if (conRecogida !== null) {
      precio = conRecogida
      origen = 'recogida'
    }

    results.push({
      producto: item.codigo,
      precio,
      cantidad: item.cantidad,
      subtotal: importeLinea(precio, item.cantidad),
      origen,
    })
  }

  return results
}

/**
 * Resolve a single product price (pure function).
 */
export function resolverPrecioUnitario(
  codigo: ProductCode,
  cantidad: number,
  canal: Canal,
  clienteOverrides: Record<string, number> | null,
  precioManual: number | null | undefined,
  tiers: PrecioTier[],
  productoConfig: ProductoConfig | undefined,
  recogerBotellon = false,
): { precio: number; origen: ItemPedidoResuelto['origen'] } {
  if (precioManual && precioManual > 0) {
    return { precio: precioManual, origen: 'manual' }
  }

  if (clienteOverrides) {
    const parsed = parsePreciosEspeciales(
      typeof clienteOverrides === 'string' ? clienteOverrides : JSON.stringify(clienteOverrides),
    )
    const channelOverride = parsed[canal]?.[codigo]
    if (channelOverride && channelOverride > 0) {
      return { precio: channelOverride, origen: 'cliente' }
    }
  }

  let precio = 0
  let origen: ItemPedidoResuelto['origen'] = 'base'

  if (tiers.length > 0) {
    const bestTier = elegirTramo(tiers, cantidad, canal)
    if (bestTier) {
      precio = bestTier.precio
      origen = 'volumen'
    }
  }

  if (precio === 0 && productoConfig?.precioBase && productoConfig.precioBase > 0) {
    precio = productoConfig.precioBase
    origen = 'base'
  }

  if (canal === 'DOMICILIO' && precio > 0 && origen === 'base' && productoConfig?.aplicaDomicilio) {
    precio = sumarPreciosUnitarios(precio, productoConfig.sobreCostoDomicilio)
  }

  const conRecogida = precioConRecogida(codigo, canal, recogerBotellon, origen, productoConfig)
  if (conRecogida !== null) return { precio: conRecogida, origen: 'recogida' }

  return { precio, origen }
}

/**
 * #1315 — regla de Ernei (22 dic): un faltante de producto se cobra, por unidad, al precio
 * por unidad más caro del producto, nunca al precio por volumen. Antifraude: el repartidor
 * puede vender la unidad cara y reportar el precio barato.
 *
 * Devuelve el precio unitario más alto que la lista vigente puede cobrar en cualquier canal
 * (Punto o Domicilio) y para cualquier cantidad, con las mismas reglas de
 * `resolverPrecioUnitario` (el precio base y su recargo solo cuentan donde ningún tramo
 * cubre la cantidad). Sin especiales de cliente ni precio manual. 0 si no hay precio.
 *
 * Pendiente (#353, PR 1313): el recargo de recogida del botellón no está en la lista; cuando
 * exista, el faltante de botellón debe incluirlo (Ernei: 10.000).
 */
export function precioUnitarioMasAlto(
  codigo: ProductCode,
  tiers: PrecioTier[],
  productoConfig: ProductoConfig | undefined,
): number {
  // Los precios cambian solo en los bordes de los tramos: basta con probar esas cantidades.
  const cantidades = new Set<number>([1])
  for (const t of tiers) {
    cantidades.add(Math.max(1, t.cantMin))
    if (t.cantMax !== null) cantidades.add(t.cantMax + 1)
  }
  let max = 0
  for (const canal of ['PUNTO', 'DOMICILIO'] as const) {
    for (const cantidad of cantidades) {
      const tramo = elegirTramo(tiers, cantidad, canal)
      const { precio } = resolverPrecioUnitario(
        codigo, cantidad, canal, null, null, tramo ? [tramo] : [], productoConfig,
      )
      if (precio > max) max = precio
    }
  }
  return max
}
