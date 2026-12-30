/**
 * PrismaEmbarqueRepository.
 *
 * Prisma implementation of IEmbarqueRepository.
 */

import { prisma } from '@/lib/prisma'
import { startOfDayBogota, inicioDiaSiguienteBogota } from '@/lib/dates'
import { getNextNumero } from '@/lib/sequence'
import { EmbarqueMapper } from '../mappers/EmbarqueMapper'
import {
  claveAltaEmbarque,
  type IEmbarqueRepository,
  type EmbarqueFilter,
} from '../../domain/repositories/IEmbarqueRepository'
import type { TransactionClient } from '../transactions/PrismaTransactionManager'
import { Embarque } from '../../domain/entities/Embarque'
import { Carga } from '../../domain/value-objects/Carga'
import { EstadoEmbarque } from '../../domain/value-objects/EstadoEmbarque'
import type { Prisma } from '@prisma/client'

type TxOrPrisma = TransactionClient | typeof prisma

function getTx(tx: unknown): TxOrPrisma {
  return (tx as TxOrPrisma) ?? prisma
}

export class PrismaEmbarqueRepository implements IEmbarqueRepository {
  async findById(id: string, tx?: unknown): Promise<Embarque | null> {
    const client = getTx(tx)
    const raw = await client.embarque.findUnique({
      where: { id },
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        gastos: true,
      },
    })
    if (!raw) return null
    return EmbarqueMapper.fromPrisma(raw)
  }

  async findByOfflineId(offlineId: string, tx?: unknown, opciones?: { soloAlta: boolean; carga: Record<string, number> }): Promise<Embarque | null> {
    const client = getTx(tx)
    // Despacho, edición y cierre pueden sustituir Embarque.offlineId.
    // La carga inicial permanece y su offlineId es único.
    const alta = await client.embarqueCarga.findUnique({
      where: { offlineId: claveAltaEmbarque(offlineId) },
      select: { embarqueId: true, productos: { select: { producto: true, cantidad: true } }, movimientos: { select: { tipo: true, producto: true, cantidad: true } } },
    })
    if (alta) {
      if (alta.movimientos.length !== alta.productos.length || alta.productos.some(p =>
          alta.movimientos.filter(m => m.tipo === 'CARGA' && m.producto === p.producto && m.cantidad === p.cantidad).length !== 1))
        throw new Error('EMBARQUE_REFERENCIA_DISTINTA')
      if (opciones && (alta.productos.length !== Object.values(opciones.carga).filter(n => n > 0).length ||
          alta.productos.some(p => opciones.carga[p.producto] !== p.cantidad)))
        throw new Error('EMBARQUE_REFERENCIA_DISTINTA')
      return this.findById(alta.embarqueId, tx)
    }
    // Solo operaciones previas al protocolo 2 pueden usar el campo mutable.
    if (opciones?.soloAlta) return null
    const raw = await client.embarque.findFirst({
      where: { offlineId },
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        gastos: true,
      },
    })
    if (!raw) return null
    return EmbarqueMapper.fromPrisma(raw)
  }

  async findByTrabajadorAndFecha(trabajadorId: string, fecha: Date, tx?: unknown): Promise<Embarque | null> {
    const client = getTx(tx)
    // FIX Fase 2 §3.3: antes setHours(0,0,0,0) naive (UTC en Vercel).
    // Ahora: zona Bogotá explícita.
    const fechaStr = fecha.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
    const startOfDay = startOfDayBogota(fechaStr)
    const inicioManana = inicioDiaSiguienteBogota(fechaStr) // #746: límite exclusivo del día

    const raw = await client.embarque.findFirst({
      where: {
        trabajadorId,
        fecha: { gte: startOfDay, lt: inicioManana },
        // Protección legada de solicitudes de alta sin una referencia estable.
        estado: { in: ['ABIERTO', 'EN_RUTA'] },
      },
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        gastos: true,
      },
    })
    if (!raw) return null
    return EmbarqueMapper.fromPrisma(raw)
  }

  async findMany(filters: EmbarqueFilter, tx?: unknown): Promise<Embarque[]> {
    const client = getTx(tx)
    const where: Prisma.EmbarqueWhereInput = {}

    if (filters.fechaDesde || filters.fechaHasta) {
      const dateFilter: Record<string, Date> = {}
      if (filters.fechaDesde) dateFilter.gte = filters.fechaDesde
      if (filters.fechaHasta) dateFilter.lte = filters.fechaHasta
      where.fecha = dateFilter as Prisma.DateTimeFilter
    }
    if (filters.estado) {
      where.estado = filters.estado
    }
    if (filters.trabajadorId) {
      where.trabajadorId = filters.trabajadorId
    }
    if (filters.rutaId) {
      where.rutaId = filters.rutaId
    }

    const raw = await client.embarque.findMany({
      where,
      orderBy: { fecha: 'desc' },
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        _count: { select: { pedidos: true, gastos: true } },
      },
    })

    return raw.map((r) => EmbarqueMapper.fromPrisma(r))
  }

  async findWithPedidos(id: string, tx?: unknown): Promise<Embarque | null> {
    const client = getTx(tx)
    const raw = await client.embarque.findUnique({
      where: { id },
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        gastos: true,
        pedidos: {
          include: {
            cliente: true,
            pagos: true,
            items: true,
            factura: true,
          },
        },
      },
    })
    if (!raw) return null
    return EmbarqueMapper.fromPrisma(raw)
  }

  async findWithProductos(id: string, tx?: unknown): Promise<Embarque | null> {
    const client = getTx(tx)
    const raw = await client.embarque.findUnique({
      where: { id },
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        gastos: true,
      },
    })
    if (!raw) return null
    return EmbarqueMapper.fromPrisma(raw)
  }

  async findWithGastos(id: string, tx?: unknown): Promise<Embarque | null> {
    const client = getTx(tx)
    const raw = await client.embarque.findUnique({
      where: { id },
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        gastos: true,
      },
    })
    if (!raw) return null
    return EmbarqueMapper.fromPrisma(raw)
  }

  async create(
    data: {
      trabajadorId: string
      rutaId?: string
      carga: Carga
      tipoMoto?: string
      capacidadKg: number
      baseDinero: number
      horaSalida?: Date
      stockSnapshot?: Record<string, number>
      codigoVisita?: string
      obs?: string
      createdById?: string
      numero: number
      numeroDia: number
      offlineId?: string
    },
    tx?: unknown,
  ): Promise<Embarque> {
    const client = getTx(tx)
    const prismaData = EmbarqueMapper.toPrismaCreate(data)

    const raw = await client.embarque.create({
      data: prismaData as Prisma.EmbarqueCreateInput,
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        gastos: true,
      },
    })

    return EmbarqueMapper.fromPrisma(raw)
  }

  async update(
    id: string,
    data: Partial<{
      estado: EstadoEmbarque
      trabajadorId: string
      rutaId?: string
      horaSalida?: Date
      horaLlegada?: Date
      carga: Carga
      tipoMoto?: string
      baseDinero: number
      codigoVisita?: string
      obs?: string
      dineroEntregado: number
      offlineId?: string
    }>,
    tx?: unknown,
  ): Promise<Embarque> {
    const client = getTx(tx)
    const prismaData = EmbarqueMapper.toPrismaUpdate(data)

    const raw = await client.embarque.update({
      where: { id },
      data: prismaData as Prisma.EmbarqueUpdateInput,
      include: {
        trabajador: { select: { nombre: true, usaMoto: true, capacidadKg: true } },
        ruta: { select: { nombre: true } },
        productos: true,
        gastos: true,
      },
    })

    return EmbarqueMapper.fromPrisma(raw)
  }

  async delete(id: string, tx?: unknown): Promise<void> {
    const client = getTx(tx)
    await client.embarque.delete({ where: { id } })
  }

  async getNextNumeroDia(fecha: Date, tx?: unknown): Promise<number> {
    const client = getTx(tx)
    // FIX Fase 2 §3.3: zona Bogotá explícita.
    const fechaStr = fecha.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
    const startOfDay = startOfDayBogota(fechaStr)
    const inicioManana = inicioDiaSiguienteBogota(fechaStr) // #746: límite exclusivo del día

    const count = await client.embarque.count({
      where: {
        fecha: { gte: startOfDay, lt: inicioManana },
      },
    })

    return count + 1
  }

  async getNextNumero(tx?: unknown): Promise<number> {
    // #427: antes `numero` copiaba `numeroDia` (el conteo del día) y se repetía cada día.
    return getNextNumero(getTx(tx), { model: 'embarque' })
  }
}
