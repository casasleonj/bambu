import { prisma } from '@/lib/prisma'
import type { PrismaClient } from '@prisma/client'
import {
  resolverPreciosPedido as resolverPreciosDominio,
  resolverPrecioUnitario,
} from '@/modules/pedidos/domain/services/pricing-algorithm.service'
import type { CanalTarifa } from '@/modules/pedidos/domain/types'
import { encontrarViolacionesPrecioMinimo, type VioladorPrecioMinimo } from '@/modules/pedidos/domain/services/precio-minimo.service'

export type { CanalTarifa }

// #1058 (F1 de #1060): el algoritmo de precio vive SOLO en el servicio de
// dominio. Este módulo carga datos (Prisma) y adapta tipos; no decide precios.
export { parsePreciosEspeciales } from '@/modules/pedidos/domain/services/pricing-algorithm.service'

// Product codes matching the Producto.codigo values in the database
export const PRODUCT_CODES = [
  'PACA_AGUA',
  'PACA_HIELO',
  'BOTELLON',
  'BOLSA_AGUA',
  'BOLSA_HIELO',
] as const

export type ProductCode = typeof PRODUCT_CODES[number]
export type Canal = 'PUNTO' | 'DOMICILIO'

export interface PrecioResuelto {
  codigo: ProductCode
  precio: number
  cantidad: number
  subtotal: number
  origen: 'manual' | 'cliente' | 'volumen' | 'base' | 'recogida'
}

/**
 * Resolve the price for a single product.
 * Priority: precioManual > clienteOverrides (by canal) > PrecioVolumen tier > 0
 * If DOMICILIO and producto.aplicaDomicilio, adds sobreCostoDomicilio.
 */
export async function resolverPrecio(
  codigo: ProductCode,
  cantidad: number,
  canal: Canal,
  clienteOverrides?: Record<string, number> | null,
  precioManual?: number | null,
  db?: PrismaClient | Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>,
): Promise<{ precio: number; origen: PrecioResuelto['origen'] }> {
  // Manual y especial se deciden sin consultar la base (igual que antes).
  const previo = resolverPrecioUnitario(codigo, cantidad, canal, clienteOverrides ?? null, precioManual, [], undefined)
  if (previo.origen === 'manual' || previo.origen === 'cliente') return previo

  const client = db || prisma

  // El tramo que cubre la cantidad: del canal o de ambos; gana el de mayor cantMin y,
  // a igualdad, el del canal específico ('AMBOS' ordena antes que 'DOMICILIO'/'PUNTO').
  const tier = await client.precioVolumen.findFirst({
    where: {
      producto: { codigo },
      cantMin: { lte: cantidad },
      activo: true,
      canal: { in: ['AMBOS', canal] },
      OR: [
        { cantMax: { gte: cantidad } },
        { cantMax: null },
      ],
    },
    orderBy: [{ cantMin: 'desc' }, { canal: 'desc' }],
  })

  const producto = await client.producto.findUnique({
    where: { codigo },
    select: { aplicaDomicilio: true, sobreCostoDomicilio: true, precioBase: true },
  })

  return resolverPrecioUnitario(
    codigo, cantidad, canal, null, null,
    // La consulta ya eligió el tramo que cubre la cantidad: el dominio solo
    // necesita su precio, así que no se vuelve a filtrar por límites.
    tier ? [{ cantMin: 0, cantMax: null, precio: Number(tier.precio), precioMinimo: tier.precioMinimo !== null ? Number(tier.precioMinimo) : null }] : [],
    producto
      ? {
          aplicaDomicilio: producto.aplicaDomicilio,
          sobreCostoDomicilio: Number(producto.sobreCostoDomicilio),
          precioBase: Number(producto.precioBase),
        }
      : undefined,
  )
}

type DbLike = PrismaClient | Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>

/**
 * Precios especiales vigentes de un cliente. Prioridad: negocio → cliente.
 * #1058: los del negocio solo valen si el negocio PERTENECE al cliente; un
 * `negocioId` ajeno se ignora (nunca aplica el precio especial de otro cliente).
 * Fuente única: la usan `resolverPreciosPedido` y el adaptador de pedidos.
 */
export async function cargarPreciosEspeciales(
  client: DbLike,
  clienteId: string,
  negocioId?: string | null,
): Promise<Record<string, number> | null> {
  if (negocioId) {
    const negocio = await client.negocio.findUnique({
      where: { id: negocioId },
      select: { preciosEspeciales: true, clienteId: true },
    })
    if (negocio?.clienteId === clienteId && negocio.preciosEspeciales) {
      try {
        return JSON.parse(negocio.preciosEspeciales)
      } catch { /* JSON inválido: se usa el del cliente */ }
    }
  }
  const cliente = await client.cliente.findUnique({
    where: { id: clienteId },
    select: { preciosEspeciales: true },
  })
  if (cliente?.preciosEspeciales) {
    try {
      return JSON.parse(cliente.preciosEspeciales)
    } catch { /* JSON inválido: sin especiales */ }
  }
  return null
}

export type TiersByCode = Record<string, Array<{ cantMin: number; cantMax: number | null; precio: number; canal?: CanalTarifa; precioMinimo?: number | null }>>
export type ProductosByCode = Record<string, { aplicaDomicilio: boolean; sobreCostoDomicilio: number; precioBase: number; precioRecogidaDomicilio?: number | null }>

/**
 * Batch-loads volume tiers + product configs for a set of product codes in
 * exactly 2 parallel queries, no matter how many codes/items are involved.
 *
 * Extracted out of resolverPreciosPedido() so callers that already resolved
 * clienteOverrides themselves (e.g. /api/precios/resolver, which enforces
 * negocio-ownership before trusting preciosEspeciales — see route.ts) can
 * reuse the batching without duplicating or bypassing that check.
 */
export async function cargarTiersYProductos(
  activeCodes: ProductCode[],
  db?: PrismaClient | Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>,
): Promise<{ tiersByCode: TiersByCode; productosByCode: ProductosByCode }> {
  const tiersByCode: TiersByCode = {}
  const productosByCode: ProductosByCode = {}
  if (activeCodes.length === 0) return { tiersByCode, productosByCode }

  const client = db || prisma
  const [allTiers, allProductos] = await Promise.all([
    client.precioVolumen.findMany({
      where: {
        producto: { codigo: { in: activeCodes } },
        activo: true,
      },
      include: { producto: true },
      orderBy: [{ producto: { codigo: 'asc' } }, { cantMin: 'asc' }],
    }),
    client.producto.findMany({
      where: { codigo: { in: activeCodes } },
      select: { codigo: true, aplicaDomicilio: true, sobreCostoDomicilio: true, precioBase: true, precioRecogidaDomicilio: true },
    }),
  ])

  for (const tier of allTiers) {
    const code = tier.producto.codigo
    if (!tiersByCode[code]) tiersByCode[code] = []
    tiersByCode[code].push({
      cantMin: tier.cantMin,
      cantMax: tier.cantMax,
      precio: Number(tier.precio),
      canal: tier.canal as CanalTarifa,
      precioMinimo: tier.precioMinimo !== null ? Number(tier.precioMinimo) : null,
    })
  }

  for (const prod of allProductos) {
    productosByCode[prod.codigo] = {
      aplicaDomicilio: prod.aplicaDomicilio,
      sobreCostoDomicilio: Number(prod.sobreCostoDomicilio),
      precioBase: Number(prod.precioBase),
      precioRecogidaDomicilio: prod.precioRecogidaDomicilio !== null ? Number(prod.precioRecogidaDomicilio) : null,
    }
  }

  return { tiersByCode, productosByCode }
}

/**
 * Resolve prices for a set of items using ALREADY-LOADED tiers/product
 * configs (no DB access — pure function). Same priority order as
 * resolverPrecio(): manual > cliente/negocio override > volume tier > base
 * price, plus domicilio surcharge.
 */
export function resolverPreciosConContexto(
  items: Array<{ codigo: ProductCode; cantidad: number; precioManual?: number }>,
  canal: Canal,
  clienteOverrides: Record<string, number> | null,
  tiersByCode: TiersByCode,
  productosByCode: ProductosByCode,
): PrecioResuelto[] {
  return resolverPreciosDominio({ items, canal, clienteOverrides, tiersByCode, productosByCode })
    .map((r) => ({ codigo: r.producto, precio: r.precio, cantidad: r.cantidad, subtotal: r.subtotal, origen: r.origen }))
}

/**
 * Resolve prices for all products in a pedido.
 * Uses a SINGLE batch query for all volume tiers + products.
 * Returns a map of product code -> resolved price info.
 *
 * NUEVO: Supports negocioId — checks negocio.preciosEspeciales first,
 * then falls back to cliente.preciosEspeciales for backward compatibility.
 */
export async function resolverPreciosPedido(
  items: Array<{ codigo: ProductCode; cantidad: number; precioManual?: number }>,
  canal: Canal,
  clienteId?: string,
  negocioId?: string | null,
  db?: PrismaClient | Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>,
): Promise<PrecioResuelto[]> {
  const clienteOverrides = clienteId ? await cargarPreciosEspeciales(db || prisma, clienteId, negocioId) : null

  // Batch load all relevant volume tiers + product configs in ONE query each
  const activeCodes = items.filter(i => i.cantidad > 0).map(i => i.codigo)
  const { tiersByCode, productosByCode } = await cargarTiersYProductos(activeCodes, db)

  return resolverPreciosConContexto(items, canal, clienteOverrides, tiersByCode, productosByCode)
}

/**
 * Get the default price table for display (e.g., in PedidoForm).
 * Returns all active prices grouped by product.
 */
export interface FilaTabla { cantMin: number; cantMax: number | null; precio: number; precioMinimo: number | null; canal: CanalTarifa }

export async function getPriceTable(): Promise<Record<ProductCode, FilaTabla[]>> {
  const precios = await prisma.precioVolumen.findMany({
    where: { activo: true },
    include: { producto: true },
    orderBy: [{ producto: { codigo: 'asc' } }, { cantMin: 'asc' }, { canal: 'asc' }],
  })

  const table: Record<string, FilaTabla[]> = {}
  for (const p of precios) {
    const code = p.producto.codigo
    if (!table[code]) table[code] = []
    table[code].push({
      cantMin: p.cantMin,
      cantMax: p.cantMax,
      precio: Number(p.precio),
      precioMinimo: p.precioMinimo !== null ? Number(p.precioMinimo) : null,
      canal: p.canal as CanalTarifa,
    })
  }

  return table as Record<ProductCode, FilaTabla[]>
}

/**
 * commit 1.1 plan antifraude: retorna la lista flat de precioMinimos
 * para alimentar el detector de alertas (PRECIO_POR_DEBAJO_TABLA).
 *
 * Solo incluye tuplas con precioMinimo !== null (las nulls son
 * "sin restriccion" y el detector las skipea).
 */
export async function getPrecioMinimos(): Promise<
  Array<{ producto: string; cantMin: number; cantMax: number | null; precioMinimo: number | null; canal: CanalTarifa }>
> {
  const rows = await prisma.precioVolumen.findMany({
    where: { activo: true, precioMinimo: { not: null } },
    include: { producto: { select: { codigo: true } } },
  })
  return rows.map((r) => ({
    producto: r.producto.codigo,
    cantMin: r.cantMin,
    cantMax: r.cantMax,
    precioMinimo: r.precioMinimo !== null ? Number(r.precioMinimo) : null,
    canal: r.canal as CanalTarifa,
  }))
}

/**
 * D5 (#1060): líneas resueltas por debajo del mínimo de su tramo. Lista vacía = se puede guardar.
 * Carga los tramos con el mismo cargador que `resolverPreciosPedido`.
 */
export async function validarPreciosMinimos(
  resueltos: PrecioResuelto[],
  canal: Canal,
  db?: PrismaClient | Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>,
  permiteManualValido = false,
): Promise<VioladorPrecioMinimo[]> {
  const codigos = resueltos.filter(r => r.cantidad > 0 && r.origen !== 'cliente').map(r => r.codigo)
  if (codigos.length === 0) return []
  const { tiersByCode } = await cargarTiersYProductos(codigos, db)
  return encontrarViolacionesPrecioMinimo(
    resueltos.map(r => ({ codigo: r.codigo, cantidad: r.cantidad, precio: r.precio, origen: r.origen })),
    canal,
    tiersByCode,
    permiteManualValido,
  )
}
