import { respuestaErrorCliente } from '@/lib/clientes-error'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { SafeUrlSchema } from '@/lib/validators'
import { z } from 'zod'
import { logAudit } from '@/lib/audit'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiList, apiError } from '@/lib/api-response'
import { BarrioNoEncontradoError, resolverBarrioParaVinculo } from '@/lib/barrios/barrio-service'
import { normalizarHorario, resumenHorario, validarHorario } from '@/lib/negocio-horario'
import { EvaluarImpactoUbicacionUseCase } from '@/modules/pedidos/application/use-cases/EvaluarImpactoUbicacionUseCase'

const evaluarImpactoUbicacion = new EvaluarImpactoUbicacionUseCase()

const NegocioCreateSchema = z.object({
  clienteId: z.string().min(1),
  nombre: z.string().min(1, 'Nombre requerido'),
  tipoNegocio: z.string().optional(),
  direccion: z.string().optional(),
  barrio: z.string().optional(),
  // F1-BARRIO-CANONICO: si se envía, el server resuelve el Barrio y
  // sincroniza `barrio` (texto legacy) con su nombre canónico.
  barrioId: z.string().min(1).optional(),
  referencia: z.string().optional(),
  linkUbicacion: SafeUrlSchema.optional().or(z.literal('')),
  horaApertura: z.string().optional(),
  rutaId: z.string().optional().nullable(),
  preciosEspeciales: z.string().optional().nullable(),
  habAgua: z.boolean().optional().default(true),
  habHielo: z.boolean().optional().default(true),
  habBotellon: z.boolean().optional().default(true),
  habBolsaAgua: z.boolean().optional().default(true),
  habBolsaHielo: z.boolean().optional().default(true),
  frecuencia: z.string().optional().nullable(),
  cadaNDias: z.number().int().min(1).optional().nullable(),
  /** #836 F2: horario semanal. Al actualizar, REEMPLAZA el conjunto; omitirlo no lo toca; `[]` lo borra. */
  horarios: z.array(z.object({
    diaSemana: z.number().int().min(0).max(6),
    desde: z.string(),
    hasta: z.string(),
  })).max(28).optional(),
})

const NegocioUpdateSchema = NegocioCreateSchema.partial()

// GET /api/negocios?clienteId=xxx
export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult

  const { searchParams } = new URL(request.url)
  const clienteId = searchParams.get('clienteId')

  try {
    const where = clienteId ? { clienteId } : {}

    const negocios = await prisma.negocio.findMany({
      where,
      include: {
        cliente: { select: { id: true, nombre: true, apellido: true, telefono: true } },
        ruta: { select: { id: true, nombre: true } },
        horarios: { select: { diaSemana: true, desde: true, hasta: true }, orderBy: [{ diaSemana: 'asc' }, { desde: 'asc' }] },
        _count: { select: { pedidos: true } },
      },
      orderBy: { nombre: 'asc' },
    })

    return apiList(negocios)
  } catch (_error) {
    return apiError('Error al obtener negocios', 500)
  }
}

// POST /api/negocios
export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const body = await request.json()
    const parsed = NegocioCreateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, { formErrors: [formatZodError(parsed.error)] })
    }
    // #836 F2: `horarios` no es una columna; se quita de los datos del negocio y se guarda aparte.
    const horariosNuevos = parsed.data.horarios
    delete parsed.data.horarios
    const erroresHorario = horariosNuevos ? validarHorario(horariosNuevos) : []
    if (erroresHorario.length) return apiError('Datos inválidos', 400, { formErrors: erroresHorario })

    // F1-BARRIO-CANONICO (fix revisión pre-merge): verificar el Cliente,
    // resolver el Barrio y crear el Negocio DENTRO de la misma transacción
    // — antes la resolución (`resolverBarrioParaVinculo` sin tx) ocurría
    // como operación separada del `negocio.create` posterior, dejando una
    // ventana donde un rename concurrente del Barrio podía producir un
    // Negocio con `barrioId` correcto pero `barrio` desincronizado. Mismo
    // patrón ya usado en PUT /api/negocios.
    const negocio = await prisma.$transaction(async (tx) => {
      const cliente = await tx.cliente.findUnique({
        where: { id: parsed.data.clienteId },
        select: { id: true },
      })
      if (!cliente) throw new Error('CLIENTE_NOT_FOUND')

      // F1-BARRIO-CANONICO: si llega barrioId, resuelve el Barrio y
      // sincroniza el string legacy `barrio` con su nombre canónico.
      let barrioLegacy = parsed.data.barrio
      if (parsed.data.barrioId) {
        let barrioCanonico
        try {
          barrioCanonico = await resolverBarrioParaVinculo(parsed.data.barrioId, tx)
        } catch (err) {
          if (err instanceof BarrioNoEncontradoError) throw new Error('BARRIO_NOT_FOUND')
          throw err
        }
        barrioLegacy = barrioCanonico.nombre
      }

      return tx.negocio.create({
        data: {
          ...parsed.data,
          barrio: barrioLegacy,
          createdById: authResult.user?.id,
          // (se vuelve a fijar `horarios` porque el tipo de `parsed.data` aún lo incluye como arreglo)
          horarios: horariosNuevos?.length ? { create: normalizarHorario(horariosNuevos) } : undefined,
        },
        include: {
          cliente: { select: { id: true, nombre: true, apellido: true } },
          ruta: { select: { id: true, nombre: true } },
          horarios: { select: { diaSemana: true, desde: true, hasta: true } },
        },
      })
    })

    logAudit({
      entidad: 'Negocio',
      registroId: negocio.id,
      accion: 'CREATE',
      datos: { nombre: negocio.nombre, clienteId: negocio.clienteId, ...(horariosNuevos?.length ? { horario: resumenHorario(horariosNuevos) } : {}) },
      usuarioId: authResult.user?.id,
    })

    return apiSuccess({ negocio, message: 'Negocio creado exitosamente' })
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    if (error instanceof Error) {
      if (error.message === 'CLIENTE_NOT_FOUND') return apiError('Cliente no encontrado', 404)
      if (error.message === 'BARRIO_NOT_FOUND') return apiError('El barrio seleccionado no existe', 400)
    }
    return apiError('Error al crear negocio', 500)
  }
}

// PUT /api/negocios?id=xxx
export async function PUT(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const url = new URL(request.url)
    const id = url.searchParams.get('id')
    if (!id) return apiError('ID requerido', 400)

    const body = await request.json()
    const parsed = NegocioUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, { formErrors: [formatZodError(parsed.error)] })
    }
    // #836 F2: `horarios` no es una columna; se quita de los datos del negocio y se guarda aparte.
    const horarios = parsed.data.horarios
    delete parsed.data.horarios
    const erroresHorario = horarios ? validarHorario(horarios) : []
    if (erroresHorario.length) return apiError('Datos inválidos', 400, { formErrors: erroresHorario })

    // FIX F-35b / #1413: conservar el control optimista sin convertir
    // timestamptz a Date (JavaScript pierde los microsegundos). La versión
    // de fila xmin también detecta dos escrituras con el mismo timestamp.
    // Primer snapshot sin lock; después de resolver el barrio, bloquear
    // SOLO la versión original y mantener ese lock hasta terminar la tx.
    // NO KEY UPDATE serializa ediciones sin bloquear FK de nuevos pedidos.
    let vinculoAudit: { barrioId: string; nombreBarrio: string } | null = null

    const result = await prisma.$transaction(async (tx) => {
      const [existing] = await tx.$queryRaw<Array<{
        version: string; updatedAtExacto: string; barrioId: string | null; direccion: string | null; barrio: string | null
      }>>`
        SELECT xmin::text AS version, "updatedAt"::text AS "updatedAtExacto", "barrioId", direccion, barrio
        FROM public."Negocio" WHERE id = ${id}
      `
      if (!existing) throw new Error('NEGOCIO_NOT_FOUND')

      // F1-BARRIO-CANONICO: si llega barrioId, resuelve el Barrio y
      // sincroniza el string legacy `barrio`. Si el negocio no tenía
      // barrioId antes, es una vinculación explícita (auditada aparte).
      if (parsed.data.barrioId) {
        let barrioCanonico
        try {
          // El nombre canónico no puede cambiar entre la lectura y el vínculo.
          // Renombrar barrio adquiere primero el lock de Barrio y luego Negocio.
          await tx.$queryRaw`SELECT id FROM public."Barrio" WHERE id = ${parsed.data.barrioId} FOR SHARE`
          barrioCanonico = await resolverBarrioParaVinculo(parsed.data.barrioId, tx)
        } catch (err) {
          if (err instanceof BarrioNoEncontradoError) throw new Error('BARRIO_NOT_FOUND')
          throw err
        }
        parsed.data.barrio = barrioCanonico.nombre
        if (!existing.barrioId) {
          vinculoAudit = { barrioId: barrioCanonico.id, nombreBarrio: barrioCanonico.nombre }
        }
      }

      const bloqueado = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM public."Negocio" WHERE id = ${id}
          AND xmin = ${existing.version}::xid
          AND "updatedAt" = ${existing.updatedAtExacto}::timestamptz
        FOR NO KEY UPDATE
      `
      if (bloqueado.length !== 1) throw new Error('NEGOCIO_MODIFICADO_POR_OTRO_ADMIN')

      const updateResult = await tx.negocio.updateMany({
        where: { id }, // lock de la versión exacta retenido por esta transacción
        data: horarios !== undefined ? { ...parsed.data, updatedAt: new Date() } : parsed.data,
      })
      if (updateResult.count === 0) {
        throw new Error('NEGOCIO_MODIFICADO_POR_OTRO_ADMIN')
      }

      // #836 F2: el horario se REEMPLAZA completo dentro de la misma transacción (nunca queda a medias).
      if (horarios !== undefined) {
        await tx.negocioHorario.deleteMany({ where: { negocioId: id } })
        if (horarios.length) {
          await tx.negocioHorario.createMany({ data: normalizarHorario(horarios).map((h) => ({ negocioId: id, ...h })) })
        }
      }

      // F3 (Impacto en Demanda): señal informativa para Pedidos pendientes
      // que todavía dependían de esta dirección — nunca bloquea ni revierte
      // el update de arriba.
      if ('direccion' in parsed.data || 'barrio' in parsed.data) {
        await evaluarImpactoUbicacion.execute({
          origenTipo: 'NEGOCIO',
          origenId: id,
          direccionAnterior: existing.direccion,
          barrioAnterior: existing.barrio,
          direccionNueva: (parsed.data.direccion as string | undefined) ?? existing.direccion,
          barrioNueva: (parsed.data.barrio as string | undefined) ?? existing.barrio,
          tx,
        })
      }

      return tx.negocio.findUnique({
        where: { id },
        include: {
          cliente: { select: { id: true, nombre: true, apellido: true } },
          ruta: { select: { id: true, nombre: true } },
          horarios: { select: { diaSemana: true, desde: true, hasta: true }, orderBy: [{ diaSemana: 'asc' }, { desde: 'asc' }] },
        },
      })
    })

    if (!result) throw new Error('NEGOCIO_NOT_FOUND')

    logAudit({
      entidad: 'Negocio',
      registroId: id,
      accion: 'UPDATE',
      datos: horarios !== undefined ? { ...parsed.data, horario: resumenHorario(horarios) } : parsed.data,
      usuarioId: authResult.user?.id,
    })

    if (vinculoAudit) {
      logAudit({
        entidad: 'Negocio',
        registroId: id,
        accion: 'UPDATE',
        datos: { vinculoBarrio: vinculoAudit },
        usuarioId: authResult.user?.id,
      })
    }

    return apiSuccess({ negocio: result, message: 'Negocio actualizado exitosamente' })
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    // FIX F-35b: mapear errores thrown desde la tx
    if (error instanceof Error) {
      if (error.message === 'NEGOCIO_NOT_FOUND') {
        return apiError('Negocio no encontrado', 404)
      }
      if (error.message === 'BARRIO_NOT_FOUND') {
        return apiError('El barrio seleccionado no existe', 400)
      }
      if (error.message === 'NEGOCIO_MODIFICADO_POR_OTRO_ADMIN') {
        return apiError('El negocio fue modificado por otro admin. Recarga y vuelve a intentar.', 409)
      }
    }
    return apiError('Error al actualizar negocio', 500)
  }
}

// DELETE /api/negocios?id=xxx
export async function DELETE(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const url = new URL(request.url)
    const id = url.searchParams.get('id')
    if (!id) return apiError('ID requerido', 400)

    // FIX F-35c: read+check+delete DENTRO de prisma.$transaction.
    // Antes: findUnique con _count.pedidos + check + delete sin tx.
    // Si un pedido se crea entre el count y el delete, FK
    // constraint falla con 500. Raro pero posible.
    //
    // Ahora: prisma.$transaction con row lock. Re-leer el count
    // dentro de la tx. Si hay pedidos, throw NEGOCIO_TIENE_PEDIDOS.
    // Si no, delete. Atómico.
    const deleted = await prisma.$transaction(async (tx) => {
      const existing = await tx.negocio.findUnique({
        where: { id },
        include: { _count: { select: { pedidos: true } } },
      })
      if (!existing) {
        throw new Error('NEGOCIO_NOT_FOUND')
      }

      // Prevent deletion if there are associated pedidos
      if (existing._count.pedidos > 0) {
        throw new Error(`NEGOCIO_TIENE_PEDIDOS:${existing._count.pedidos}`)
      }

      await tx.negocio.delete({ where: { id } })

      return existing
    })

    logAudit({
      entidad: 'Negocio',
      registroId: id,
      accion: 'DELETE',
      datos: { nombre: deleted.nombre },
      usuarioId: authResult.user?.id,
    })

    return apiSuccess({ message: 'Negocio eliminado exitosamente' })
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    // FIX F-35c: mapear errores thrown desde la tx
    if (error instanceof Error) {
      if (error.message === 'NEGOCIO_NOT_FOUND') {
        return apiError('Negocio no encontrado', 404)
      }
      if (error.message.startsWith('NEGOCIO_TIENE_PEDIDOS:')) {
        const count = error.message.split(':')[1]
        return apiError(
          `No se puede eliminar: tiene ${count} pedido(s) asociado(s)`,
          400,
        )
      }
    }
    return apiError('Error al eliminar negocio', 500)
  }
}
