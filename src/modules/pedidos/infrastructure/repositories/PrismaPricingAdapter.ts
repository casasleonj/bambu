/**
 * PrismaPricingAdapter.
 *
 * Implements IPricingPort by loading data from Prisma and delegating
 * to the pure pricing algorithm domain service.
 */

import { prisma } from '@/lib/prisma'
import { cargarPreciosEspeciales, cargarTiersYProductos } from '@/lib/pricing'
import type { ProductCode } from '@/shared/domain'
import type { Canal, ItemPedidoResuelto } from '../../domain/types'
import type { IPricingPort, PricingData } from '../../domain/repositories/IPricingPort'
import { resolverPreciosPedido } from '../../domain/services/pricing-algorithm.service'
import type { TransactionClient } from '../transactions/PrismaTransactionManager'

export class PrismaPricingAdapter implements IPricingPort {
  async loadPricingContext(
    clienteId: string | undefined,
    negocioId: string | null | undefined,
    activeCodes: ProductCode[],
    tx?: TransactionClient,
  ): Promise<PricingData> {
    const client = tx || prisma

    // 1. Precios especiales (negocio solo si pertenece al cliente; fuente única en lib/pricing)
    const clienteOverrides = clienteId ? await cargarPreciosEspeciales(client, clienteId, negocioId) : null

    // 2. Rangos y configuración de producto (cargador único en lib/pricing)
    const { tiersByCode, productosByCode } = await cargarTiersYProductos(activeCodes, client)

    return { clienteOverrides, tiersByCode, productosByCode }
  }

  async resolverPrecios(
    items: Array<{ codigo: ProductCode; cantidad: number; precioManual?: number }>,
    canal: Canal,
    pricingData: PricingData,
    opciones?: { recogerBotellon?: boolean },
  ): Promise<ItemPedidoResuelto[]> {
    return resolverPreciosPedido({
      items,
      canal,
      clienteOverrides: pricingData.clienteOverrides,
      tiersByCode: pricingData.tiersByCode,
      productosByCode: pricingData.productosByCode,
      recogerBotellon: opciones?.recogerBotellon === true,
    })
  }
}
