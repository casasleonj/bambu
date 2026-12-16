import type { Prisma, PrismaClient } from '@prisma/client'
/**
 * Gastos & Embarques Repositories.
 *
 * Wraps Prisma queries for expenses and shipments.
 */

import { prisma } from '@/shared/infrastructure'
import { sumarGastosVigentes } from '@/lib/gastos-correcciones'

export interface GastosRepository {
  sumByDateRange(start: Date, end: Date): Promise<number>
}

export interface EmbarquesRepository {
  countAbiertos(): Promise<number>
}

export class PrismaGastosRepository implements GastosRepository {
  constructor(
    private readonly db: PrismaClient | Prisma.TransactionClient = prisma,
  ) {}
  async sumByDateRange(start: Date, end: Date): Promise<number> {
    const where = { fecha: { gte: start, lt: end } }
    const total = '$transaction' in this.db
      ? await this.db.$transaction(tx => sumarGastosVigentes(tx, where), { isolationLevel: 'RepeatableRead' })
      : await sumarGastosVigentes(this.db, where)
    return total.toNumber()
  }
}

export class PrismaEmbarquesRepository implements EmbarquesRepository {
  async countAbiertos(): Promise<number> {
    return prisma.embarque.count({ where: { estado: 'ABIERTO' } })
  }
}
