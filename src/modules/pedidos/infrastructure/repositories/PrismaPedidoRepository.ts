import { leerExigibles } from '@/lib/entregas-exigibles-db'
/**
 * PrismaPedidoRepository.
 *
 * Implements IPedidoRepository using Prisma.
 */

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { startOfDayBogota, inicioDiaSiguienteBogota } from '@/lib/dates'
import { Pedido } from '../../domain/entities/Pedido'
import { PedidoId } from '../../domain/value-objects/PedidoId'
import type { IPedidoRepository, PedidoFilter } from '../../domain/repositories/IPedidoRepository'
import { PedidoMapper } from '../mappers/PedidoMapper'
import type { TransactionClient } from '../transactions/PrismaTransactionManager'
import { CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'
import { normalizeCanalFilter } from '@/lib/pedido-canal'

export class PrismaPedidoRepository implements IPedidoRepository {
  async findById(id: PedidoId, tx?: TransactionClient): Promise<Pedido | null> {
    const client = tx || prisma
    const raw = await client.pedido.findUnique({
      where: { id: id.get() },
      include: { items: true, pagos: true },
    })
    if (!raw) return null
    return PedidoMapper.fromPrisma(raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0])
  }

  /**
   * Find by id and include the associated Factura with its abonos.
   * This is kept in the Prisma implementation only (not the domain port)
   * because it is a persistence-specific projection used by the detail API.
   */
  async findByIdWithFactura(
    id: PedidoId,
    tx?: TransactionClient,
  ): Promise<{ pedido: Pedido; factura: Parameters<typeof PedidoMapper.fromPrisma>[0]['factura'] } | null> {
    const client = tx || prisma
    const raw = await client.pedido.findUnique({
      where: { id: id.get() },
      include: {
        items: true,
        pagos: true,
        factura: {
          include: { abonos: { orderBy: { fecha: 'desc' } } },
        },
      },
    })
    if (!raw) return null
    const typedRaw = raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0]
    return {
      pedido: PedidoMapper.fromPrisma(typedRaw),
      factura: typedRaw.factura,
    }
  }

  async findByNumero(numero: number, tx?: TransactionClient): Promise<Pedido | null> {
    const client = tx || prisma
    const raw = await client.pedido.findFirst({
      where: { numero },
      include: { items: true, pagos: true },
    })
    if (!raw) return null
    return PedidoMapper.fromPrisma(raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0])
  }

  // FIX F-N10: búsqueda por offlineId para dedup offline-first.
  // El índice Pedido.offlineId @unique garantiza que la búsqueda es O(1).
  // Usado en CrearPedidoUseCase.execute() para detectar reenvíos
  // de requests offline antes de hacer trabajo wasted.
  async findByOfflineId(offlineId: string, tx?: TransactionClient): Promise<Pedido | null> {
    const client = tx || prisma
    const raw = await client.pedido.findUnique({
      where: { offlineId },
      include: { items: true, pagos: true },
    })
    if (!raw) return null
    return PedidoMapper.fromPrisma(raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0])
  }

  // FASE 1 (ADR-IDEMPOTENCIA-001): dedup por clave idempotente persistida
  // para los comandos entrega/anular/cancelar (paridad con envioOfflineId).
  async findByEntregaOfflineId(offlineId: string, tx?: TransactionClient): Promise<Pedido | null> {
    const client = tx || prisma
    const raw = await client.pedido.findUnique({
      where: { entregaOfflineId: offlineId },
      include: { items: true, pagos: true },
    })
    if (!raw) return null
    return PedidoMapper.fromPrisma(raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0])
  }

  async findByAnulacionOfflineId(offlineId: string, tx?: TransactionClient): Promise<Pedido | null> {
    const client = tx || prisma
    const raw = await client.pedido.findUnique({
      where: { anulacionOfflineId: offlineId },
      include: { items: true, pagos: true },
    })
    if (!raw) return null
    return PedidoMapper.fromPrisma(raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0])
  }

  async findByCancelacionOfflineId(offlineId: string, tx?: TransactionClient): Promise<Pedido | null> {
    const client = tx || prisma
    const raw = await client.pedido.findUnique({
      where: { cancelacionOfflineId: offlineId },
      include: { items: true, pagos: true },
    })
    if (!raw) return null
    return PedidoMapper.fromPrisma(raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0])
  }

  async findMany(
    filter?: PedidoFilter,
    options?: { take?: number; skip?: number; orderBy?: 'asc' | 'desc' },
    tx?: TransactionClient,
  ): Promise<Pedido[]> {
    const client = tx || prisma
    const where = await this.buildWhere(filter, client)
    const raw = await client.pedido.findMany({
      where,
      orderBy: { numero: options?.orderBy ?? 'desc' },
      take: options?.take,
      skip: options?.skip,
      include: { items: true, pagos: true },
    })
    return raw.map(r => PedidoMapper.fromPrisma(r as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0]))
  }

  async count(filter?: PedidoFilter, tx?: TransactionClient): Promise<number> {
    const client = tx || prisma
    const where = await this.buildWhere(filter, client)
    return client.pedido.count({ where })
  }

  async save(pedido: Pedido, tx?: TransactionClient, options?: { offlineId?: string; pedidoOrigenId?: string }): Promise<Pedido> {
    const client = tx || prisma
    const data = PedidoMapper.toPrismaCreate(pedido)
    // Offline-first: si viene offlineId, se persiste para dedup al reenviar
    if (options?.offlineId) {
      data.offlineId = options.offlineId
    }
    // G11 (decisión PO 2026-09-06, "B. Nueva demanda"): referencia al Pedido
    // que originó esta nueva demanda, para trazabilidad. Inmutable — solo se
    // setea al crear, nunca se actualiza después.
    if (options?.pedidoOrigenId) {
      data.pedidoOrigenId = options.pedidoOrigenId
    }
    const raw = await client.pedido.create({
      data: data as unknown as Parameters<typeof client.pedido.create>[0]['data'],
      include: { items: true, pagos: true },
    })
    return PedidoMapper.fromPrisma(raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0])
  }

  async update(pedido: Pedido, tx?: TransactionClient): Promise<Pedido> {
    const client = tx || prisma
    const data = PedidoMapper.toPrismaUpdate(pedido)
    const pedidoId = pedido.id.get()

    // Ítems IN SITU (por producto), no `deleteMany` + `create`: esa forma
    // regeneraba cada fila y perdía las columnas que el dominio no modela
    // (`autorizadoPorAdmin`, `autorizadoPorId`, `autorizadoEn` — marca
    // antifraude de un precio manual autorizado). Una línea cuyo precio u
    // origen CAMBIÓ pierde su autorización (era del precio anterior); las
    // demás conservan todas sus columnas.
    const existentes = await client.pedidoItem.findMany({ where: { pedidoId } })
    const usados = new Set<string>()
    const crear: Array<Record<string, unknown>> = []
    const nuevos = PedidoMapper.toPrismaItemsCreate(pedido)
    // Identidad de línea = producto. Si (estado inválido) hubiera líneas
    // repetidas, se empareja primero la que coincide EXACTO (cantidad/precio) y
    // luego cualquiera libre del mismo producto: cada fila existente conserva su
    // id y sus marcas de autorización; nunca se mezclan ni se pierden líneas.
    const emparejar = (nuevo: Record<string, unknown>) =>
      existentes.find((e) => !usados.has(e.id) && e.producto === nuevo.producto &&
        e.cantPedido === nuevo.cantPedido && Number(e.precio) === Number(nuevo.precio)) ??
      existentes.find((e) => !usados.has(e.id) && e.producto === nuevo.producto)
    for (const nuevo of nuevos) {
      const previo = emparejar(nuevo)
      if (!previo) {
        crear.push(nuevo)
        continue
      }
      usados.add(previo.id)
      const precioCambio =
        Number(previo.precio) !== Number(nuevo.precio) || previo.precioOrigen !== nuevo.precioOrigen
      await client.pedidoItem.update({
        where: { id: previo.id },
        data: {
          cantPedido: nuevo.cantPedido as number,
          cantEntrega: nuevo.cantEntrega as number,
          cantRegaloPedido: nuevo.cantRegaloPedido as number,
          cantRegaloEntrega: nuevo.cantRegaloEntrega as number,
          regaloAutorizadoPorId: nuevo.regaloAutorizadoPorId as string | null,
          regaloAutorizadoEn: nuevo.regaloAutorizadoEn as Date | null,
          regaloMotivo: nuevo.regaloMotivo as string | null,
          precio: nuevo.precio as never,
          subtotal: nuevo.subtotal as never,
          precioOrigen: nuevo.precioOrigen as string,
          ...(precioCambio ? { autorizadoPorAdmin: false, autorizadoPorId: null, autorizadoEn: null } : {}),
        },
      })
    }
    const sobrantes = existentes.filter((e) => !usados.has(e.id)).map((e) => e.id)
    if (sobrantes.length > 0) {
      await client.pedidoItem.deleteMany({ where: { id: { in: sobrantes } } })
    }
    if (crear.length > 0) {
      await client.pedidoItem.createMany({
        data: crear.map((c) => ({ ...c, pedidoId })) as unknown as Prisma.PedidoItemCreateManyInput[],
      })
    }

    const raw = await client.pedido.update({
      where: { id: pedidoId },
      data: data as unknown as Prisma.PedidoUpdateInput,
      include: { items: true, pagos: true },
    })

    return PedidoMapper.fromPrisma(raw as unknown as Parameters<typeof PedidoMapper.fromPrisma>[0])
  }

  async findPendingByCliente(
    clienteId: string,
    tx?: TransactionClient,
  ): Promise<Array<{ id: string; numero: number; saldo: number }>> {
    const client = tx || prisma
    const exigibles = await leerExigibles(client, { clienteId, saldo: { gt: 0 } })
    const raw = await client.pedido.findMany({ where: { id: { in: [...exigibles].filter(([, n]) => n > 0).map(([id]) => id) } },
      select: { id: true, numero: true }, orderBy: { numero: 'asc' } })
    return raw.map(p => ({ id: p.id, numero: p.numero, saldo: exigibles.get(p.id) ?? 0 }))
  }

  async countByClienteAndDate(clienteId: string, date: Date, tx?: TransactionClient): Promise<number> {
    const client = tx || prisma
    // FIX Fase 2 §3.3: antes usaba setHours(0,0,0,0) naive (UTC en Vercel),
    // corriendo la query 5h. Ahora: zona Bogotá explícita.
    const dateStr = date.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
    const start = startOfDayBogota(dateStr)
    const end = inicioDiaSiguienteBogota(dateStr) // #746: límite exclusivo del día
    return client.pedido.count({
      where: {
        clienteId,
        fecha: { gte: start, lt: end },
      },
    })
  }

  private async buildWhere(filter: PedidoFilter | undefined, client: Pick<TransactionClient, 'pedido'>): Promise<Record<string, unknown>> {
    const where: Record<string, unknown> = {}
    // #515: las consultas de Fiados/Alertas tienen alcance propio. Una fecha,
    // canal o estado conservados en la URL de Pedidos no limitan estas vistas.
    // Se conserva el cliente solicitado y cualquier restricción de ownership.
    if (filter?.scope) {
      if (filter.clienteId) where.clienteId = filter.clienteId
      if (filter.embarqueId !== undefined) where.embarqueId = filter.embarqueId
      if (filter.scope === 'fiados') {
        const exigibles = await leerExigibles(client, { clienteId: filter.clienteId, saldo: { gt: 0 }, estadoEntrega: { notIn: ['CANCELADO', 'ANULADO'] } })
        where.id = { in: [...exigibles].filter(([, monto]) => monto > 0).map(([id]) => id) }
        where.saldo = { gt: 0 }
        if (!filter.clienteId) where.clienteId = { not: CANONICAL_CONSUMIDOR_FINAL_ID }
      }
      return where
    }
    if (filter?.id && filter.id.length > 0) where.id = { in: filter.id }
    if (filter?.clienteId) where.clienteId = filter.clienteId
    if (filter?.pedidoOrigenId) where.pedidoOrigenId = filter.pedidoOrigenId
    if (filter?.embarqueId !== undefined) where.embarqueId = filter.embarqueId
    if (filter?.estadoEntrega && filter.estadoEntrega.length > 0) where.estadoEntrega = { in: filter.estadoEntrega }
    if (filter?.estadoPago && filter.estadoPago.length > 0) where.estadoPago = { in: filter.estadoPago }
    if (filter?.origen && filter.origen.length > 0) where.origen = { in: filter.origen }
    // G6: filtro por `canal` canónico. `filter.tipo` (legacy) se normaliza con
    // el mismo helper que usan los callers (evita divergencia).
    const canalValues = normalizeCanalFilter([...(filter?.canal ?? []), ...(filter?.tipo ?? [])])
    if (canalValues.length === 1) {
      where.canal = canalValues[0]
    } else if (canalValues.length > 1) {
      where.canal = { in: canalValues }
    }
    if (filter?.desde || filter?.hasta) {
      where.fecha = {}
      if (filter.desde) (where.fecha as Record<string, Date>).gte = filter.desde
      if (filter.hasta) (where.fecha as Record<string, Date>).lt = filter.hasta
    }
    // F8-i: faceta "Solo habituales" = el Pedido ES realmente recurrente
    // (relación canónica del dominio: lo generó `generarPedidosRecurrentes`
    // con `origen='RECURRENTE'` + `recurrenteBatchId`). NO es "el cliente
    // tiene una recurrencia activa" — un pedido histórico normal de un
    // cliente que hoy tiene recurrencia NO es habitual. Toma precedencia
    // sobre `filter.origen` (intención más específica); interseca con el
    // resto de filtros vía los otros campos AND'd de `where`.
    if (filter?.conRecurrencia) {
      where.origen = 'RECURRENTE'
    }
    return where
  }
}
