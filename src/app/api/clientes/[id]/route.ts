import { clienteIdDeLectura } from '@/lib/clientes-unificacion'
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library'
import { formatZodError } from '@/lib/utils'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ClienteUpdateSchema } from '@/lib/validators'
import { ROLES } from '@/lib/constants'
import { logAudit } from '@/lib/audit'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { publishRealtimeEvent } from '@/lib/realtime'
import { BarrioNoEncontradoError, resolverBarrioParaVinculo } from '@/lib/barrios/barrio-service'
import { EvaluarImpactoUbicacionUseCase } from '@/modules/pedidos/application/use-cases/EvaluarImpactoUbicacionUseCase'
import { exigirTelefonoClienteDisponible } from '@/lib/clientes-telefono-db'
import { exigirClienteNoUnificado } from '@/lib/clientes-unificacion'
import { respuestaErrorCliente } from '@/lib/clientes-error'

const evaluarImpactoUbicacion = new EvaluarImpactoUbicacionUseCase()

// Extrae info util del error de Prisma/PostgreSQL para logging.
// Devuelve: { pgCode, pgMessage, tableName, httpStatus, summary }.
// httpStatus=500 por defecto; 503 si la DB esta caida (3D000/08006).
function classifyDbError(err: unknown): {
  pgCode?: string
  pgMessage?: string
  tableName?: string
  summary: string
  httpStatus: number
} {
  if (err && typeof err === 'object') {
    const e = err as {
      code?: string
      message?: string
      meta?: { code?: string; table?: string; constraint?: string }
    }
    const pgCode = e.code ?? e.meta?.code
    const pgMessage = e.message
    const tableName = e.meta?.table
    let summary = 'unknown'
    let httpStatus = 500
    if (pgCode === '42501') {
      summary = `permission denied${tableName ? ` for table ${tableName}` : ''}`
      httpStatus = 500
    } else if (pgCode === 'P2025') {
      summary = 'record not found'
      httpStatus = 404
    } else if (pgCode === 'P2002') {
      summary = 'unique constraint violation'
      httpStatus = 409
    } else if (pgCode === '3D000' || pgCode === '08006') {
      summary = 'database unavailable'
      httpStatus = 503
    }
    return { pgCode, pgMessage, tableName, summary, httpStatus }
  }
  return { summary: 'unknown', httpStatus: 500 }
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id: solicitado } = await params
  try {
    const id = await clienteIdDeLectura(prisma, solicitado)
    const cliente = await prisma.cliente.findUnique({
      where: { id, activo: true },
      include: {
        pedidos: {
          orderBy: { fecha: 'desc' },
          take: 20,
          include: {
            items: {
              select: {
                id: true,
                producto: true,
                cantPedido: true,
                cantEntrega: true,
                precio: true,
                subtotal: true,
              },
            },
          },
        },
        _count: { select: { pedidos: true } },
        plantillaRecurrente: true,
        // 1FN (Fase 3): incluir contactos desde la tabla ContactoCliente.
        // Antes la columna `Cliente.contactos Json?` proveía los contactos
        // directamente; ahora es una relación Prisma.
        contactos: {
          orderBy: { nombre: 'asc' },
        },
        // Incluir negocios activos con shape completo para el panel de detalle,
        // evitando el fetch secuencial /api/negocios y la ventana stale.
        negocios: {
          where: { activo: true },
          orderBy: { nombre: 'asc' },
          select: {
            id: true,
            nombre: true,
            tipoNegocio: true,
            direccion: true,
            barrio: true,
            barrioId: true,
            referencia: true,
            linkUbicacion: true,
            horaApertura: true,
            horarios: { select: { diaSemana: true, desde: true, hasta: true }, orderBy: [{ diaSemana: 'asc' }, { desde: 'asc' }] },
            clienteId: true,
            lat: true,
            lng: true,
            ruta: { select: { id: true, nombre: true } },
            _count: { select: { pedidos: true } },
          },
        },
      },
    })
    if (!cliente) return apiError('Not found', 404)

    // Calculate consumption pattern from last 10 delivered orders
    const pedidosEntregados = cliente.pedidos.filter(p => p.estadoEntrega === 'ENTREGADO').slice(0, 10)
    let frecuenciaSugerida: { dias: number; label: string } | null = null
    let productosSugeridos: Array<{ codigo: string; nombre: string; frecuencia: number; cantidadPromedio: number }> = []

    if (pedidosEntregados.length >= 2) {
      // Calculate average days between orders
      const fechas = pedidosEntregados.map(p => new Date(p.fecha).getTime()).sort((a, b) => a - b)
      let totalDias = 0
      let count = 0
      for (let i = 1; i < fechas.length; i++) {
        const diff = (fechas[i] - fechas[i - 1]) / (1000 * 60 * 60 * 24)
        if (diff > 0 && diff < 90) { // ignore gaps > 90 days
          totalDias += diff
          count++
        }
      }
      if (count > 0) {
        const avgDias = Math.round(totalDias / count)
        frecuenciaSugerida = {
          dias: avgDias,
          label: avgDias === 1 ? 'Diario' : `Cada ${avgDias} días`,
        }
      }

      // Calculate product frequency and average quantity
      const productStats: Record<string, { count: number; totalQty: number }> = {}
      const productNames: Record<string, string> = {
        cPacaAguaPed: 'Paca de Agua',
        cPacaHieloPed: 'Paca de Hielo',
        cBotellonFabPed: 'Botellón Fábrica',
        cBotellonDomPed: 'Botellón Domicilio',
        cBolsaAguaPed: 'Bolsa Agua',
        cBolsaHieloPed: 'Bolsa Hielo',
      }

      for (const p of pedidosEntregados) {
        for (const key of Object.keys(productNames)) {
          const qty = (p as unknown as Record<string, number>)[key] || 0
          if (qty > 0) {
            if (!productStats[key]) productStats[key] = { count: 0, totalQty: 0 }
            productStats[key].count++
            productStats[key].totalQty += qty
          }
        }
      }

      productosSugeridos = Object.entries(productStats)
        .map(([key, stats]) => ({
          codigo: key,
          nombre: productNames[key],
          frecuencia: Math.round((stats.count / pedidosEntregados.length) * 100),
          cantidadPromedio: Math.round(stats.totalQty / stats.count),
        }))
        .filter(p => p.frecuencia >= 30) // only show products bought in >= 30% of orders
        .sort((a, b) => b.frecuencia - a.frecuencia)
    }

    const serialized = JSON.parse(JSON.stringify(cliente))
    serialized.clienteId = serialized.id
    serialized.frecuenciaSugerida = frecuenciaSugerida
    serialized.productosSugeridos = productosSugeridos
    // FIX C-FIADOS-2: saldoPendiente debe ser solo de pedidos ENTREGADOS fiados.
    serialized.saldoPendiente = cliente.pedidos
      .filter((p: { estadoEntrega: string; saldo: { toNumber: () => number } | number }) =>
        p.estadoEntrega === 'ENTREGADO' && Number(p.saldo) > 0
      )
      .reduce((sum: number, p: { saldo: { toNumber: () => number } | number }) => sum + Number(p.saldo), 0)

    return apiSuccess({ cliente: serialized })
  } catch (error) {
    const cls = classifyDbError(error)
    logger.error(
      {
        err: error,
        route: 'GET /api/clientes/[id]',
        clienteId: solicitado,
        pgCode: cls.pgCode,
        tableName: cls.tableName,
        summary: cls.summary,
      },
      `GET cliente falló: ${cls.summary}`,
    )
    // En dev exponemos el codigo PG en X-Error-Code para debugging rapido.
    const devHeaders =
      process.env.NODE_ENV !== 'production' && cls.pgCode
        ? { 'X-Error-Code': cls.pgCode, 'X-Error-Summary': cls.summary }
        : undefined
    return NextResponse.json(
      { success: false, error: { message: 'Error' } },
      { status: cls.httpStatus, headers: devHeaders },
    )
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    const body = await request.json()
    const parsed = ClienteUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    // F1-BARRIO-CANONICO (fix revisión pre-merge): resolver el Barrio y
    // persistir barrioId+barrio DENTRO de la misma transacción que el
    // update — antes la resolución (`prisma.barrio.findUnique`) ocurría
    // como una operación separada, fuera de cualquier transacción, con una
    // ventana abierta hasta el `updateMany` posterior. Un rename concurrente
    // del Barrio en esa ventana podía dejar `barrioId` apuntando al Barrio
    // correcto pero `barrio` con un nombre que ya no correspondía —
    // violando el contrato de consistencia dual-write de F1. Mismo patrón
    // ya usado en PUT /api/negocios.
    let vinculoAudit: { barrioId: string; nombreBarrio: string } | null = null
    let huboUpdate = false

    // FIX F-N20 (hallazgo 26): optimistic locking con updatedAt.
    // Antes: prisma.cliente.update directo SIN tx ni check de updatedAt.
    // Ahora: leer updatedAt, updateMany con condición atómica — todo
    // dentro de la misma transacción que la resolución de Barrio.
    const cliente = await prisma.$transaction(async (tx) => {
      await exigirClienteNoUnificado(tx, id)
      const existing = await tx.cliente.findUnique({
        where: { id, activo: true },
        select: { updatedAt: true, barrioId: true, direccion: true, barrio: true },
      })
      if (!existing) throw new Error('CLIENTE_NOT_FOUND')
      const { updatedAt: revision, ...cambios } = parsed.data
      if (revision && new Date(revision).getTime() !== existing.updatedAt.getTime()) {
        throw new Error('CLIENTE_MODIFICADO_POR_OTRO_USUARIO')
      }
      // La revisión es una precondición, nunca un valor a persistir.
      delete parsed.data.updatedAt
      if (cambios.telefono !== undefined) await exigirTelefonoClienteDisponible(tx, cambios.telefono, id)

      // F1-BARRIO-CANONICO: si llega barrioId, resuelve el Barrio y
      // sincroniza el string legacy `barrio` con su nombre canónico. Un
      // barrioId inválido nunca se acepta en silencio. Si el cliente NO
      // tenía barrioId antes (registro legacy), esto es una "vinculación"
      // explícita — se audita como su propio evento además del UPDATE
      // genérico de abajo.
      if (parsed.data.barrioId) {
        let barrioCanonico
        try {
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

      if (Object.keys(parsed.data).length === 0) {
        // No hay cambios de cliente: re-leer y devolver estado actual.
        // huboUpdate queda false → se salta el audit/realtime de abajo,
        // igual que el comportamiento original.
        return tx.cliente.findUnique({
          where: { id },
          include: { contactos: { orderBy: { nombre: 'asc' } } },
        })
      }

      const updateResult = await tx.cliente.updateMany({
        where: {
          id,
          activo: true,
          updatedAt: existing.updatedAt,
        },
        data: parsed.data,
      })

      if (updateResult.count === 0) {
        throw new Error('CLIENTE_MODIFICADO_POR_OTRO_USUARIO')
      }
      huboUpdate = true

      // F3 (Impacto en Demanda): señal informativa para Pedidos pendientes
      // que todavía dependían de esta dirección — nunca bloquea ni revierte
      // el update de arriba. Solo evalúa si direccion/barrio estaban en el
      // diff enviado (si no, ninguno de los dos cambió).
      if ('direccion' in parsed.data || 'barrio' in parsed.data) {
        await evaluarImpactoUbicacion.execute({
          origenTipo: 'CLIENTE',
          origenId: id,
          direccionAnterior: existing.direccion,
          barrioAnterior: existing.barrio,
          direccionNueva: (parsed.data.direccion as string | undefined) ?? existing.direccion,
          barrioNueva: (parsed.data.barrio as string | undefined) ?? existing.barrio,
          tx,
        })
      }

      // Re-leer para devolver el estado final
      return tx.cliente.findUnique({
        where: { id },
        include: { contactos: { orderBy: { nombre: 'asc' } } },
      })
    })

    if (!cliente) return apiError('Not found', 404)

    if (!huboUpdate) {
      // Mismo comportamiento que antes del fix: si no había cambios,
      // devolver el estado actual sin generar ruido de auditoría/realtime.
      return apiSuccess({ cliente })
    }

    logAudit({
      entidad: 'Cliente',
      registroId: cliente.id,
      accion: 'UPDATE',
      // FIX: antes solo se registraba { nombre }, sin importar qué campo
      // realmente cambió (incluida dirección/barrio) — igual que ya hace
      // la ruta PUT de Negocio, se registra el diff real enviado.
      datos: parsed.data,
      usuarioId: (authResult.user as { id?: string } | undefined)?.id,
    })

    // F1-BARRIO-CANONICO: vinculación explícita de un registro legacy
    // (barrio!=null, barrioId=null) a su Barrio canónico — evento propio,
    // distinto del UPDATE genérico de arriba, para que quede trazable en
    // el historial quién/cuándo vinculó cada cliente.
    if (vinculoAudit) {
      logAudit({
        entidad: 'Cliente',
        registroId: cliente.id,
        accion: 'UPDATE',
        datos: { vinculoBarrio: vinculoAudit },
        usuarioId: (authResult.user as { id?: string } | undefined)?.id,
      }).catch(() => {})
    }

    publishRealtimeEvent('cliente.updated', cliente.id).catch(() => {})

    return apiSuccess({ cliente })
  } catch (error) {
    const rechazo = respuestaErrorCliente(error, authResult.user?.role)
    if (rechazo) return rechazo
    if (error instanceof Error) {
      if (error.message === 'CLIENTE_NOT_FOUND') return apiError('Not found', 404)
      if (error.message === 'BARRIO_NOT_FOUND') return apiError('El barrio seleccionado no existe', 400)
      if (error.message === 'CLIENTE_MODIFICADO_POR_OTRO_USUARIO') {
        return apiError(
          'El cliente fue modificado por otro usuario. Recarga y vuelve a intentar.',
          409,
        )
      }
    }
    if (error && typeof error === 'object' && 'code' in error && (error as { code: string }).code === 'P2025') {
      return apiError('Not found', 404)
    }
    return apiError('Error updating', 500)
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    const body = await request.json()
    const { verificado, bloqueado } = body

    if (verificado === undefined && bloqueado === undefined) {
      return apiError('Debe enviar verificado o bloqueado', 400)
    }

    // FIX MEDIUM (C-VAL-2): Validar que verificado/bloqueado sean booleanos reales.
    // Previously: `if (verificado !== undefined) updateData.verificado = verificado`
    // aceptaba strings como "false" (truthy), números como 0/1, objetos, etc.
    // Esto permitía mass assignment parcial (cliente.verificado='false' se guardaba como true).
    if (verificado !== undefined && typeof verificado !== 'boolean') {
      return apiError('verificado debe ser boolean (true o false)', 400)
    }
    if (bloqueado !== undefined && typeof bloqueado !== 'boolean') {
      return apiError('bloqueado debe ser boolean (true o false)', 400)
    }

    const updateData: Record<string, unknown> = {}
    if (verificado !== undefined) {
      updateData.verificado = verificado
      if (verificado === true) {
        updateData.verificadoEn = new Date()
      }
    }
    if (bloqueado !== undefined) {
      updateData.bloqueado = bloqueado
    }

    // commit 0e: casoId opcional en el body para que la UI de /casos/[id]
    // pueda mostrar este cambio en la timeline del caso. El campo se
    // ignora silenciosamente si no se envia (backward compat con clientes
    // que ya llaman este endpoint sin casoId).
    const casoId: string | null = typeof body.casoId === 'string' ? body.casoId : null

    const cliente = await prisma.cliente.update({
      where: { id, activo: true },
      data: updateData,
    })

    logAudit({
      entidad: 'Cliente',
      registroId: cliente.id,
      accion: 'UPDATE',
      datos: { verificado: cliente.verificado, bloqueado: cliente.bloqueado },
      usuarioId: (authResult.user as { id?: string } | undefined)?.id,
      casoId,
    })

    publishRealtimeEvent('cliente.updated', cliente.id).catch(() => {})

    return apiSuccess({ cliente })
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    if (error instanceof PrismaClientKnownRequestError && error.code === 'P2025') {
      return apiError('Not found', 404)
    }
    return apiError('Error updating', 500)
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(['ADMIN', 'CONTADOR'], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    const cliente = await prisma.cliente.update({
      where: { id, activo: true },
      data: { activo: false },
    })

    if (!cliente) return apiError('Not found', 404)

    logAudit({
      entidad: 'Cliente',
      registroId: id,
      accion: 'DELETE',
      datos: { activo: false },
      usuarioId: (authResult.user as { id?: string } | undefined)?.id,
    })

    publishRealtimeEvent('cliente.deleted', id).catch(() => {})

    return apiSuccess({})
  } catch (error) {
    const rechazoCliente = respuestaErrorCliente(error)
    if (rechazoCliente) return rechazoCliente
    if (error instanceof PrismaClientKnownRequestError && error.code === 'P2025') {
      return apiError('Not found', 404)
    }
    return apiError('Error deleting', 500)
  }
}
