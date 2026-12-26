/**
 * PrismaEmbarqueProductoRepository.
 *
 * Prisma implementation of IEmbarqueProductoRepository.
 */

import { prisma } from '@/lib/prisma'
import { EmbarqueProducto } from '../../domain/entities/EmbarqueProducto'
import type { IEmbarqueProductoRepository } from '../../domain/repositories/IEmbarqueProductoRepository'
import type { ProductCode } from '../../domain/value-objects/Carga'
import type { TransactionClient } from '../transactions/PrismaTransactionManager'

type TxOrPrisma = TransactionClient | typeof prisma

function getTx(tx: unknown): TxOrPrisma {
  return (tx as TxOrPrisma) ?? prisma
}

export class PrismaEmbarqueProductoRepository implements IEmbarqueProductoRepository {
  async findByEmbarqueId(embarqueId: string, tx?: unknown): Promise<EmbarqueProducto[]> {
    const client = getTx(tx)
    const raw = await client.embarqueProducto.findMany({
      where: { embarqueId },
    })

    return raw.map(
      (p) =>
        new EmbarqueProducto({
          id: p.id,
          embarqueId: p.embarqueId,
          producto: p.producto as ProductCode,
          cargadas: p.cargadas,
          devueltas: p.devueltas,
          cambios: p.cambios,
          rotas: p.rotas,
        }),
    )
  }

  async create(
    data: {
      embarqueId: string
      producto: ProductCode
      cargadas: number
      devueltas: number
      cambios: number
      rotas: number
    },
    tx?: unknown,
  ): Promise<EmbarqueProducto> {
    const client = getTx(tx)
    const raw = await client.embarqueProducto.create({
      data,
    })

    return new EmbarqueProducto({
      id: raw.id,
      embarqueId: raw.embarqueId,
      producto: raw.producto as ProductCode,
      cargadas: raw.cargadas,
      devueltas: raw.devueltas,
      cambios: raw.cambios,
      rotas: raw.rotas,
    })
  }

  async update(
    id: string,
    data: Partial<{ cargadas: number; devueltas: number; cambios: number; rotas: number }>,
    tx?: unknown,
  ): Promise<EmbarqueProducto> {
    const client = getTx(tx)
    const raw = await client.embarqueProducto.update({
      where: { id },
      data,
    })

    return new EmbarqueProducto({
      id: raw.id,
      embarqueId: raw.embarqueId,
      producto: raw.producto as ProductCode,
      cargadas: raw.cargadas,
      devueltas: raw.devueltas,
      cambios: raw.cambios,
      rotas: raw.rotas,
    })
  }

  async registrarRetorno(
    embarqueId: string,
    producto: ProductCode,
    retorno: { devueltas: number; cambios: number; rotas: number },
    tx?: unknown,
  ): Promise<EmbarqueProducto> {
    const client = getTx(tx)
    const { devueltas, cambios, rotas } = retorno
    const raw = await client.embarqueProducto.upsert({
      where: {
        embarqueId_producto: { embarqueId, producto },
      },
      // Producto que no se cargó (p. ej. llegó por sustitución): la fila nace con carga 0.
      create: { embarqueId, producto, cargadas: 0, devueltas, cambios, rotas },
      // #1298: `cargadas` NO va aquí. Antes el cierre la ponía en 0 y el stock
      // devolvía la carga entera al almacén (100 − 0 + 3 = 103 en vez de 98).
      update: { devueltas, cambios, rotas },
    })

    return new EmbarqueProducto({
      id: raw.id,
      embarqueId: raw.embarqueId,
      producto: raw.producto as ProductCode,
      cargadas: raw.cargadas,
      devueltas: raw.devueltas,
      cambios: raw.cambios,
      rotas: raw.rotas,
    })
  }
}
