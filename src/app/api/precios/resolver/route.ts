import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { requirePermission } from '@/lib/auth-check'
import { resolverPrecio, cargarTiersYProductos, resolverPreciosConContexto, type Canal, type ProductCode } from '@/lib/pricing'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'

const PrecioResolverItemSchema = z.object({
  codigo: z.string().min(1),
  cantidad: z.number().int().min(1).optional(),
})

const PrecioResolverSchema = z.object({
  items: z.array(PrecioResolverItemSchema).optional(),
  canal: z.enum(['PUNTO', 'DOMICILIO']).optional(),
  clienteId: z.string().min(1).optional(),
  negocioId: z.string().min(1).optional(),
  codigo: z.string().min(1).optional(),
  cantidad: z.number().int().min(1).optional(),
}).refine(data => data.items || data.codigo, {
  message: 'Debe enviar items o un solo producto (codigo/cantidad/canal)',
})

export async function POST(request: NextRequest) {
  // FIX CRITICAL (C-SEC-6c): solo quien arma pedidos (view:pedidos) puede resolver precios.
  // Antes: requireAuth() — el REPARTIDOR podía calcular precios. #1074: con `view:productos` se le cerraba
  // también al ASISTENTE, que crea pedidos, y su formulario caía a precios de respaldo.
  const authResult = await requirePermission('view:pedidos')
  if (authResult instanceof Response) return authResult

  try {
    const body = await request.json()
    const parsed = PrecioResolverSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { canal, clienteId, negocioId } = parsed.data
    let clienteOverrides: Record<string, number> | null = null
    if (clienteId) {
      // Priority: negocio.preciosEspeciales → cliente.preciosEspeciales
      // Defense: ignore negocio overrides if it does not belong to the client.
      if (negocioId) {
        const negocio = await prisma.negocio.findUnique({
          where: { id: negocioId },
          select: { preciosEspeciales: true, clienteId: true },
        })
        if (negocio?.clienteId === clienteId && negocio.preciosEspeciales) {
          try { clienteOverrides = JSON.parse(negocio.preciosEspeciales) } catch { /* invalid JSON, fall through */ }
        }
      }

      if (!clienteOverrides) {
        const cliente = await prisma.cliente.findUnique({
          where: { id: clienteId },
          select: { preciosEspeciales: true },
        })
        if (cliente?.preciosEspeciales) {
          try { clienteOverrides = JSON.parse(cliente.preciosEspeciales) } catch {}
        }
      }
    }

    // Batch mode — 2 queries totales (tiers + configs de producto) sin
    // importar cuántos items vengan, en vez de hasta 2 queries POR item.
    // Los precios de volumen/producto casi nunca cambian; no hay razón para
    // pegarle a Postgres una vez por cada producto del carrito.
    if (parsed.data.items && parsed.data.items.length > 0) {
      const activeCodes = [...new Set(parsed.data.items.map(i => i.codigo as ProductCode))]
      const { tiersByCode, productosByCode } = await cargarTiersYProductos(activeCodes)
      const itemsConCantidad = parsed.data.items.map(i => ({
        codigo: i.codigo as ProductCode,
        cantidad: i.cantidad || 1,
      }))
      const resueltos = resolverPreciosConContexto(itemsConCantidad, canal as Canal, clienteOverrides, tiersByCode, productosByCode)

      const precios: Record<string, { precio: number; origen: string }> = {}
      for (const r of resueltos) {
        precios[r.codigo] = { precio: r.precio, origen: r.origen }
      }
      return apiSuccess({ precios })
    }

    // Single mode
    const result = await resolverPrecio(parsed.data.codigo as ProductCode, parsed.data.cantidad || 1, canal as Canal, clienteOverrides)
    return apiSuccess(result)
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error resolving price:')
    return apiError('Error resolving price', 500)
  }
}
