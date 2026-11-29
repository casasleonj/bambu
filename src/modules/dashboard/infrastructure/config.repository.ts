/**
 * Config & Cierre Repository.
 *
 * Wraps Prisma queries for configuration and daily close data.
 */

import type { Prisma } from '@prisma/client'
import { prisma } from '@/shared/infrastructure'
import { leerBaseDelDia } from '@/lib/base-caja-dia'

export interface CierreData {
  fecha?: Date
  necesitaValidacion?: boolean
  stockFinAgua: number | null
  stockFinHielo: number | null
}

export interface ConfigRepository {
  /** Base de caja registrada para `fecha` (YYYY-MM-DD, Bogotá); 0 informativo si no hay. */
  getBaseDia(fecha: string): Promise<number>
  getStockConfigs(): Promise<Record<string, string>>
  getLastCierre(): Promise<CierreData | null>
  getCierreBefore(endExclusive: Date): Promise<CierreData | null>
}

export class PrismaConfigRepository implements ConfigRepository {
  constructor(
    private readonly db: Pick<
      Prisma.TransactionClient,
      'config' | 'cierreDia'
    > = prisma,
  ) {}
  async getBaseDia(fecha: string): Promise<number> {
    // #748/#688: misma fuente que el Cierre. Sin base de ESA fecha → 0; nunca se hereda
    // BASE_DIA global ni la de otro día.
    return (await leerBaseDelDia(this.db, fecha))?.valor ?? 0
  }

  async getStockConfigs(): Promise<Record<string, string>> {
    // NOTA: STOCK_INI_BOTELLON eliminado — botellones son passthrough.
    const configs = await this.db.config.findMany({
      where: { clave: { in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO'] } },
    })
    return Object.fromEntries(configs.map((c) => [c.clave, c.valor]))
  }

  async getCierreBefore(endExclusive: Date): Promise<CierreData | null> {
    const cierre = await this.db.cierreDia.findFirst({
      where: { fecha: { lt: endExclusive }, necesitaValidacion: false },
      orderBy: { fecha: 'desc' },
      select: { fecha: true, necesitaValidacion: true, stockFinAgua: true, stockFinHielo: true },
    })
    return cierre ?? null
  }

  async getLastCierre(): Promise<CierreData | null> {
    const cierre = await this.db.cierreDia.findFirst({
      orderBy: { fecha: 'desc' },
      select: { stockFinAgua: true, stockFinHielo: true },
    })
    return cierre ?? null
  }
}
