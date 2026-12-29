import { evaluarEscasezExacta, deficitExtra } from '@/modules/embarques/domain/services/escasez-ruta.service'
import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES, CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { resolverPreciosPedido, validarPreciosMinimos } from '@/lib/pricing'
import { PRODUCT_CODES } from '@/modules/embarques/domain/value-objects/Carga'
import { conPedidosYEmbarque, leerCapacidadComprometida, CompromisoFisicoError } from '@/modules/embarques/domain/services/compromiso-fisico.service'
import { exigirPreciosResueltos } from '@/modules/pedidos/domain/services/precio-no-resuelto.service'
import { mapPrecioNoResueltoError } from '@/modules/pedidos/presentation/precio-no-resuelto-http'
import { logger } from '@/lib/logger'
import { getConfigBool } from '@/lib/config'

const Schema = z.object({
  embarqueId: z.string().min(1),
  items: z.array(z.object({ producto: z.enum(PRODUCT_CODES), cantidad: z.number().int().positive().max(10000) })).min(1),
}).refine(({ items }) => new Set(items.map(i => i.producto)).size === items.length)

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (auth instanceof Response) return auth
  const role = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.REPARTIDOR], auth)
  if (role instanceof Response) return role
  const { id } = await params
  try {
    const p = Schema.safeParse(await request.json())
    if (!p.success) return apiError('Revisa las cantidades adicionales.', 400)
    const { embarqueId, items } = p.data
    const ocultar = auth.user?.role === 'REPARTIDOR' && await getConfigBool('BLOQUEAR_PRECIOS_REPARTIDOR', false)
    return await conPedidosYEmbarque(embarqueId, [id], async tx => {
      const origen = await tx.pedido.findUnique({
        where: { id },
        select: { clienteId: true, negocioId: true, embarqueId: true, estadoEntrega: true, negocio: { select: { clienteId: true } } },
      })
      const ruta = await tx.embarque.findUnique({
        where: { id: embarqueId },
        select: { estado: true, trabajador: { select: { userId: true, activo: true } } },
      })
      if (auth.user?.role === 'REPARTIDOR' && (!ruta?.trabajador.activo || ruta.trabajador.userId !== auth.user.id))
        return apiError('No tienes acceso a este embarque.', 403)
      if (!origen || !ruta || origen.embarqueId !== embarqueId || ruta.estado !== 'EN_RUTA' ||
          origen.estadoEntrega === 'CANCELADO' || origen.estadoEntrega === 'ANULADO' ||
          origen.clienteId === CANONICAL_CONSUMIDOR_FINAL_ID ||
          (origen.negocio && origen.negocio.clienteId !== origen.clienteId))
        return apiError('El pedido no admite adicionales en este viaje.', 409)
      const capacidad = await leerCapacidadComprometida(tx, embarqueId)
      if (!capacidad) return apiError('No hay carga física verificada.', 409)
      const precios = await resolverPreciosPedido(items.map(i => ({ codigo: i.producto, cantidad: i.cantidad })), 'DOMICILIO', origen.clienteId, origen.negocioId, tx)
      exigirPreciosResueltos(precios.map(p => ({ codigo: p.codigo, cantidad: p.cantidad, precio: p.precio })))
      if ((await validarPreciosMinimos(precios, 'DOMICILIO', tx)).length)
        return apiError('Revisa los precios vigentes antes de ofrecer la venta.', 422)
      const faltantes = items.map(i => ({ producto: i.producto, cantidad: Math.max(0, i.cantidad - Math.max(0, capacidad.disponible[i.producto])) })).filter(i => i.cantidad > 0)
      const escasez = faltantes.length && !Object.values(capacidad.disponible).some(n => n < 0)
        ? await evaluarEscasezExacta(tx, { embarqueId, pedidoOrigenId: id, clienteOrigenId: origen.clienteId, deficit: deficitExtra(capacidad.disponible, items) })
        : null
      return apiSuccess({
        opcionesReasignacion: escasez?.opciones ?? [],
        sugerido: escasez?.sugerido ?? null,
        libre: faltantes.length === 0,
        negocioId: origen.negocioId,
        faltantes,
        precios: ocultar ? null : precios.map(p => ({ producto:p.codigo, precio:p.precio })),
        disponible: capacidad.disponible,
        total: ocultar ? null : precios.reduce((t, p) => t + Math.round(p.subtotal * 100), 0) / 100,
      })
    })
  } catch (error) {
    if (error instanceof CompromisoFisicoError) return apiError(error.message, 409, { code: error.code })
    const sinPrecio = await mapPrecioNoResueltoError(error, 'venta')
    if (sinPrecio) return apiError(sinPrecio.message, sinPrecio.status, { code: sinPrecio.code })
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Consulta de adicionales de ruta')
    return apiError('No se pudo revisar la disponibilidad.', 500)
  }
}
