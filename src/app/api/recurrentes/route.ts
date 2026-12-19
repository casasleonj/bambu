import { respuestaErrorCliente } from '@/lib/clientes-error'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole, requirePermission } from '@/lib/auth-check'
import { sanitizarSaltos, calcularProxGeneracion } from '@/lib/recurrentes'
import { hydrateProductos } from '@/lib/cliente-hydrate'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import { ROLES } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import { leerCatalogoRecurrentes } from '@/lib/recurrentes-catalogo'

import { RecurrenteCreateSchema } from '@/lib/recurrentes-create-schema'
import { resolverFechaEdicionHabitual } from '@/lib/recurrentes-fecha-edicion'

const RecurrenteUpdateSchema = z.object({
  cadaNDias: z.coerce.number().int().min(1).optional(),
  canal: z.enum(['PUNTO', 'DOMICILIO']).optional(),
  horaPreferida: z.string().regex(/^\d{2}:\d{2}$/, 'Formato HH:mm').optional().nullable(),
  productos: z.object({
    pacaAgua: z.coerce.number().int().min(0).optional(),
    pacaHielo: z.coerce.number().int().min(0).optional(),
    botellon: z.coerce.number().int().min(0).optional(),
    bolsaAgua: z.coerce.number().int().min(0).optional(),
    bolsaHielo: z.coerce.number().int().min(0).optional(),
  }).optional(),
  saltos: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  notas: z.string().max(500).optional().nullable(),
  activo: z.boolean().optional(),
  fechaInicio: z.iso.date().optional(),
  versionEsperada: z.iso.datetime().optional(),
})

// (productosToJson eliminado en Fase 3: los productos ahora viven en PlantillaProducto)

/**
 * Mapea las keys camelCase del Zod a los códigos UPPER_SNAKE_CASE
 * esperados por `PlantillaProducto.producto`. La columna legacy
 * `productos` (JSON) usaba este mismo shape; lo preservamos acá
 * para no romper consumidores.
 */
function mapProductoKey(key: string): string | null {
  const map: Record<string, string> = {
    pacaAgua: 'PACA_AGUA',
    pacaHielo: 'PACA_HIELO',
    botellon: 'BOTELLON',
    bolsaAgua: 'BOLSA_AGUA',
    bolsaHielo: 'BOLSA_HIELO',
  }
  return map[key] ?? null
}

export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const permission = await requirePermission('view:recurrentes', authResult)
  if (permission instanceof Response) return permission

  try {
    // Fase 8 (F8-0): filtro opcional por contexto — cliente XOR negocio.
    const { searchParams } = new URL(request.url)
    const clienteId = searchParams.get('clienteId')
    const negocioId = searchParams.get('negocioId')
    const incluirInactivos = searchParams.get('incluirInactivos')
    if (incluirInactivos && !['true','false'].includes(incluirInactivos)) return apiError('incluirInactivos debe ser true o false', 400)
    const where: { activo?: boolean; clienteId?: string; negocioId?: string } = incluirInactivos === 'true' ? {} : { activo: true }
    if (negocioId) where.negocioId = negocioId
    else if (clienteId) where.clienteId = clienteId

    const recurrentes = await leerCatalogoRecurrentes(where)
    const response = apiSuccess({ recurrentes, leidoAt: new Date().toISOString() })
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching recurrentes:')
    return apiError('Error al cargar recurrentes', 500)
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const body = await request.json()
    const parsed = RecurrenteCreateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { clienteId, negocioId, canal, cadaNDias, proxGeneracion: proxGeneracionInput, horaPreferida, productos, notas } = parsed.data

    // Q4: contexto determinista — negocio si viene negocioId, si no cliente.
    const contexto: { clienteId: string; negocioId: null } | { clienteId: null; negocioId: string } =
      negocioId ? { clienteId: null, negocioId } : { clienteId: clienteId as string, negocioId: null }

    const proxGeneracion = proxGeneracionInput
      ? new Date(proxGeneracionInput)
      : calcularProxGeneracion(new Date(), cadaNDias)

    // FIX F-26a: findUnique + create DENTRO de prisma.$transaction.
    // Antes: el findUnique (línea 96 antes del fix) corría FUERA
    // de tx. Dos admins creando plantilla para el mismo cliente
    // casi simultáneo pasaban el check, el segundo recibía P2002
    // → 409 (gracias al catch existente), pero el flujo wasted
    // (parsing, validación, etc.) y la UX era confusa.
    //
    // Ahora: prisma.$transaction con row lock implícito sobre la
    // unique constraint clienteId. La segunda tx espera y ve la
    // fila recién creada → 409 con mensaje específico.
    const plantilla = await prisma.$transaction(async (tx) => {
      const existente = await tx.plantillaRecurrente.findUnique({
        where: negocioId ? { negocioId } : { clienteId: clienteId as string },
      })
      if (existente) {
        throw new Error('PLANTILLA_YA_EXISTE')
      }

      const nuevaPlantilla = await tx.plantillaRecurrente.create({
        data: {
          clienteId: contexto.clienteId,
          negocioId: contexto.negocioId,
          canal,
          cadaNDias,
          horaPreferida: horaPreferida ?? null,
          proxGeneracion,
          notas: notas ?? null,
          createdById: (authResult.user as { id: string }).id,
        },
        include: {
          cliente: { select: { id: true, nombre: true, telefono: true } },
          negocio: { select: { id: true, nombre: true } },
          productos: true,
        },
      })

      // FASE 3 CONTRACT: productos ahora vive solo en PlantillaProducto
      if (productos && Object.keys(productos).length > 0) {
        const items = Object.entries(productos)
          .filter(([, cant]) => (cant ?? 0) > 0)
          .map(([prod, cant]) => {
            const codigo = mapProductoKey(prod)
            return codigo
              ? { plantillaId: nuevaPlantilla.id, producto: codigo, cantidad: cant! }
              : null
          })
          .filter((item): item is NonNullable<typeof item> => item !== null)
        if (items.length > 0) {
          await tx.plantillaProducto.createMany({ data: items })
        }
      }

      return nuevaPlantilla as typeof nuevaPlantilla & {
        productos: Array<{ producto: string; cantidad: number }>
      }
    })

    logAudit({
      entidad: 'PlantillaRecurrente',
      registroId: plantilla.id,
      accion: 'CREATE',
      datos: { contexto: negocioId ? `negocio:${negocioId}` : `cliente:${clienteId}`, cadaNDias },
      usuarioId: (authResult.user as { id: string }).id,
    })

    return apiSuccess({
      recurrente: { ...plantilla, productos: hydrateProductos(plantilla.productos) },
    }, 201)
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    // FIX F-26a: mapear error thrown desde la tx
    if (error instanceof Error && error.message === 'PLANTILLA_YA_EXISTE') {
      return apiError('Este cliente o negocio ya tiene un pedido habitual', 409)
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return apiError('Este cliente o negocio ya tiene un pedido habitual', 409)
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error creating plantilla recurrente:')
    return apiError('Error al crear plantilla recurrente', 500)
  }
}

export async function PUT(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return apiError('ID requerido', 400)

    const body = await request.json()
    const parsed = RecurrenteUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    // FIX F-26b: optimistic locking con updatedAt.
    // Antes: findUnique (línea 161) + update (línea 181) sin
    // verificar updatedAt. Dos PATCH casi simultáneos del mismo
    // recurrente con cambios a `cadaNDias` (que recalcula
    // proxGeneracion desde ultimaGeneracion) podían:
    //   T0: PATCH A lee existente.ultimaGeneracion=T0
    //   T0: PATCH B lee existente.ultimaGeneracion=T0 (mismo)
    //   T1: A hace update con cadaNDias=14, proxGeneracion recalculado
    //       desde ultimaGeneracion=T0
    //   T1: B hace update con cadaNDias=21, proxGeneracion recalculado
    //       desde ultimaGeneracion=T0 (stale)
    //   T2: Last-write-wins. La proxGeneracion calculada por el
    //       request perdedor queda en la DB.
    //
    // Ahora: updateMany con condición sobre updatedAt. Si el row
    // fue modificado entre el findUnique y el updateMany, count=0.
    // Devolvemos 409.
    const existente = await prisma.plantillaRecurrente.findUnique({ where: { id } })
    if (!existente) return apiError('Plantilla no encontrada', 404)

    if (parsed.data.versionEsperada && parsed.data.versionEsperada !== existente.updatedAt.toISOString()) {
      return apiError('La plantilla cambió desde que la abriste. Recarga y vuelve a intentar.', 409)
    }

    const data: Record<string, unknown> = {}
    const { cadaNDias, fechaInicio } = parsed.data
    if (fechaInicio !== undefined) {
      const nuevaFecha = resolverFechaEdicionHabitual(fechaInicio, existente.ultimaGeneracion)
      if (!nuevaFecha) return apiError('Elige una fecha válida desde mañana (Bogotá) y posterior a la última generación.', 400)
      data.proxGeneracion = nuevaFecha.fecha
    }
    if (cadaNDias !== undefined && cadaNDias !== existente.cadaNDias) {
      data.cadaNDias = cadaNDias
      // Una fecha elegida prevalece. Antes de la primera generación se conserva
      // la fecha de inicio; la nueva frecuencia aplica a las siguientes entregas.
      if (fechaInicio === undefined && (existente.ultimaGeneracion || !existente.proxGeneracion)) {
        data.proxGeneracion = calcularProxGeneracion(existente.ultimaGeneracion ?? new Date(), cadaNDias)
      }
    }
    if (parsed.data.canal) data.canal = parsed.data.canal
    if (parsed.data.horaPreferida !== undefined) data.horaPreferida = parsed.data.horaPreferida
    if (parsed.data.notas !== undefined) data.notas = parsed.data.notas
    if (parsed.data.activo !== undefined) data.activo = parsed.data.activo
    if (parsed.data.saltos) data.saltos = sanitizarSaltos(parsed.data.saltos)

    const updateResult = await prisma.plantillaRecurrente.updateMany({
      where: {
        id,
        updatedAt: existente.updatedAt,
      },
      data,
    })

    if (updateResult.count === 0) {
      return apiError(
        'La plantilla fue modificada por otro usuario. Recarga y vuelve a intentar.',
        409,
      )
    }

    if (parsed.data.productos) {
      // FASE 3 CONTRACT: dual-write eliminado. La columna `productos` ya no
      // existe en la tabla. Los productos se manejan via tabla PlantillaProducto.
      // Se ejecuta DESPUÉS del updateMany para que el optimistic lock
      // rechace primero si hay conflicto (si fallara, no tocaríamos productos).

      // Reemplazar todos los productos de la plantilla (deleteMany + createMany
      // atómico via transacción).
      const items = Object.entries(parsed.data.productos)
        .filter(([, cant]) => (cant ?? 0) > 0)
        .map(([prod, cant]) => {
          const codigo = mapProductoKey(prod)
          return codigo ? { producto: codigo, cantidad: cant! } : null
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)

      await prisma.$transaction(async (tx) => {
        await tx.plantillaProducto.deleteMany({ where: { plantillaId: id } })
        if (items.length > 0) {
          await tx.plantillaProducto.createMany({
            data: items.map(item => ({ ...item, plantillaId: id })),
          })
        }
      })
    }

    // Re-leer para devolver el estado final
    const plantilla = await prisma.plantillaRecurrente.findUnique({
      where: { id },
      include: {
        cliente: { select: { id: true, nombre: true } },
        productos: true,
      },
    })
    if (!plantilla) return apiError('Plantilla no encontrada', 404)  // no debería pasar

    logAudit({
      entidad: 'PlantillaRecurrente',
      registroId: plantilla.id,
      accion: 'UPDATE',
      datos: {
        cadaNDias,
        ...(data.proxGeneracion ? {
          proxGeneracionAnterior: existente.proxGeneracion?.toISOString() ?? null,
          proxGeneracionNueva: plantilla.proxGeneracion?.toISOString() ?? null,
        } : {}),
      },
      usuarioId: (authResult.user as { id: string }).id,
    })

    return apiSuccess({
      recurrente: { ...plantilla, productos: hydrateProductos(plantilla.productos) },
    })
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error updating plantilla recurrente:')
    return apiError('Error al actualizar', 500)
  }
}

export async function DELETE(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(['ADMIN', 'CONTADOR'], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return apiError('ID requerido', 400)

    const plantilla = await prisma.plantillaRecurrente.update({
      where: { id },
      data: { activo: false },
    })

    logAudit({
      entidad: 'PlantillaRecurrente',
      registroId: plantilla.id,
      accion: 'DELETE',
      datos: {},
      usuarioId: (authResult.user as { id: string }).id,
    })

    return apiSuccess({ recurrente: plantilla })
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error deleting plantilla recurrente:')
    return apiError('Error al eliminar', 500)
  }
}
