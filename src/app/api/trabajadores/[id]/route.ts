import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { TrabajadorCreateSchema, TrabajadorUpdateSchema, normalizeTrabajador } from '@/lib/validators'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { publishRealtimeEvent } from '@/lib/realtime'
import { logger } from '@/lib/logger'
import { datosPagoTrabajador } from '@/lib/trabajadores-auditoria'
import { todayInBogota } from '@/lib/date-helpers'
import { resolverTarifaProduccion } from '@/lib/produccion-tarifa'
import {
  aplicarRepreciadas, cambiaTarifa, esVigenciaTarifa, evaluarTarifaHoyEnDb,
  type ImpactoTarifaHoy, type ProduccionRepreciada, type VigenciaTarifa,
} from '@/lib/tarifa-vigencia-hoy'

class EdicionTrabajadorError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

/** El cambio de tarifa toca lo de hoy: la pantalla debe preguntar desde cuándo rige (o avisar que solo puede ser mañana). */
class ConfirmarVigenciaTarifaError extends Error {
  constructor(readonly impacto: ImpactoTarifaHoy) { super('CONFIRMAR_VIGENCIA_TARIFA') }
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    const trabajador = await prisma.trabajador.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            embarques: true,
            nominas: true,
            deudas: true,
          },
        },
      },
    })
    if (!trabajador) {
      return apiError('Trabajador no encontrado', 404)
    }
    return apiSuccess({ trabajador })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching trabajador:')
    return apiError('Error cargando trabajador')
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN')
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    const body: unknown = await request.json()
    // Desde cuándo rige un cambio de tarifa o rol: 'HOY' o 'MANANA'. Sin el campo, rige hoy salvo que toque lo ya
    // registrado hoy; en ese caso se pide confirmar (409). No es un dato del trabajador: no pasa por su esquema.
    const vigenciaCruda = typeof body === 'object' && body !== null && 'vigenciaTarifa' in body ? (body as { vigenciaTarifa: unknown }).vigenciaTarifa : undefined
    if (vigenciaCruda !== undefined && !esVigenciaTarifa(vigenciaCruda)) {
      return apiError('Vigencia de tarifa inválida', 400, { formErrors: ['Vigencia de tarifa inválida'] })
    }
    const vigenciaPedida: VigenciaTarifa | null = esVigenciaTarifa(vigenciaCruda) ? vigenciaCruda : null
    const parsed = TrabajadorUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError('Datos invalidos', 400, { formErrors: [formatZodError(parsed.error)] })
    }
    const raw = parsed.data
    const trabajador = await prisma.$transaction(async tx => {
      // #671: leer después de bloquear la fila evita perder otra edición parcial.
      await tx.$queryRaw`SELECT id FROM "Trabajador" WHERE id = ${id} FOR UPDATE`
      const actual = await tx.trabajador.findUnique({ where: { id } })
      if (!actual) throw new EdicionTrabajadorError(404, 'Trabajador no encontrado')
      let data = raw
      // Cambiar un dato de contacto no normaliza ni borra configuración salarial
      // histórica, incluso cuando esa configuración anterior era incoherente.
      if (Object.keys(raw).some(campo => campo !== 'nombre' && campo !== 'telefono')) {
        const completo = TrabajadorCreateSchema.safeParse({
          ...actual, ...datosPagoTrabajador(actual), telefono: actual.telefono ?? undefined, ...raw,
        })
        if (!completo.success) throw new EdicionTrabajadorError(400, formatZodError(completo.error))
        data = normalizeTrabajador(completo.data)
      }
      // #644: la vigencia solo cambia si cambió el plan completo.
      const frecuencia = data.frecuenciaPago === undefined ? actual.frecuenciaPago : data.frecuenciaPago
      const dias = data.diasPago ?? actual.diasPago
      const cambioPlan = frecuencia !== actual.frecuenciaPago
        || dias.length !== actual.diasPago.length
        || dias.some((d, i) => d !== actual.diasPago[i])
      // Cambio de tarifa o rol: por defecto rige desde hoy (decisión PO 2026-12-19). El historial lo registra el trigger
      // `capturar_tarifa_trabajador_1010`, que lee la marca `bambu.tarifa_vigencia` de ESTA transacción.
      const nuevo = { ...actual, ...data }
      let vigencia: VigenciaTarifa | null = null
      let repreciadas: ProduccionRepreciada[] = []
      let impacto: ImpactoTarifaHoy | null = null
      if (cambiaTarifa(actual, nuevo)) {
        const dia = todayInBogota()
        const evaluado = await evaluarTarifaHoyEnDb(tx, id, dia, {
          comPacaAgua: Number(nuevo.comPacaAgua), comPacaHielo: Number(nuevo.comPacaHielo), comBotellon: Number(nuevo.comBotellon),
        })
        impacto = evaluado.impacto
        if (vigenciaPedida === null && impacto.requiereConfirmacion) throw new ConfirmarVigenciaTarifaError(impacto)
        if (vigenciaPedida === 'HOY' && !impacto.permiteHoy) throw new ConfirmarVigenciaTarifaError(impacto)
        vigencia = vigenciaPedida ?? 'HOY'
        if (vigencia === 'HOY') {
          repreciadas = evaluado.repreciadas
          await tx.$queryRaw`SELECT set_config('bambu.tarifa_vigencia', 'HOY', true)`
        }
      }
      const guardado = await tx.trabajador.update({ where: { id }, data: {
        ...data,
        telefono: raw.telefono === undefined ? undefined : data.telefono,
        ...(cambioPlan ? { frecuenciaDesde: data.frecuenciaPago ? new Date() : null } : {}),
      } })
      if (vigencia !== null && cambiaTarifa(nuevo, guardado)) {
        // La tarifa evaluada debe ser la que quedó guardada; si no, el recálculo de hoy no correspondería.
        throw new Error('TARIFA_GUARDADA_DISTINTA_A_LA_EVALUADA')
      }
      if (vigencia === 'HOY') {
        // Si la base no tiene el trigger que entiende la marca (migración sin aplicar), la versión quedaría para mañana y el
        // recálculo de hoy no coincidiría con lo que resuelve después la producción: se revierte todo.
        const vigente = await resolverTarifaProduccion(tx, id, todayInBogota(), { comPacaAgua: 0, comPacaHielo: 0, comBotellon: 0 })
        if (vigente.origen !== 'VERSION' || vigente.fechaVigencia !== todayInBogota()
          || Math.round(vigente.comPacaAgua * 100) !== Math.round(Number(guardado.comPacaAgua) * 100)
          || Math.round(vigente.comPacaHielo * 100) !== Math.round(Number(guardado.comPacaHielo) * 100)
          || Math.round(vigente.comBotellon * 100) !== Math.round(Number(guardado.comBotellon) * 100)) {
          throw new Error('VIGENCIA_HOY_NO_REGISTRADA')
        }
        await aplicarRepreciadas(tx, repreciadas)
      }
      const antes = datosPagoTrabajador(actual), despues = datosPagoTrabajador(guardado)
      await logAudit({
        entidad: 'Trabajador', registroId: id, accion: 'UPDATE',
        datos: { nombre: guardado.nombre, rol: guardado.rol, antes, despues,
          vigenteDesde: JSON.stringify(antes) === JSON.stringify(despues) ? null : guardado.updatedAt.toISOString(),
          ...(vigencia === null ? {} : {
            vigenciaTarifa: vigencia,
            produccionesRecalculadas: repreciadas.map((r) => {
              const d = impacto?.producciones.find((x) => x.produccionId === r.produccionId)
              return { produccionId: r.produccionId, antes: d?.antes ?? null, despues: r.comSellTotal }
            }),
          }) },
        usuarioId: (authResult.user as { id?: string } | undefined)?.id,
      }, tx)
      return guardado
    })

    publishRealtimeEvent('trabajador.updated', trabajador.id).catch(() => {})

    return apiSuccess({ trabajador })
  } catch (error) {
    if (error instanceof EdicionTrabajadorError) return apiError(error.message, error.status, { formErrors: [error.message] })
    if (error instanceof ConfirmarVigenciaTarifaError) {
      return apiError(
        error.impacto.permiteHoy ? 'Confirma desde cuándo rige la tarifa nueva' : 'Este cambio solo puede regir desde mañana',
        409, { code: 'CONFIRMAR_VIGENCIA_TARIFA', vigenciaTarifa: error.impacto },
      )
    }
    const msg = error instanceof Error ? error.message : 'Unknown'
    console.error('PUT trabajador error:', msg)
    return apiError('Error actualizando trabajador')
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN')
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  try {
    // FIX F-N18 (hallazgo 31): read+check+update DENTRO de tx.
    //
    // Antes: el read del trabajdor y el count de embarques activos
    // se hacían FUERA de tx. Dos requests casi simultáneos podían:
    //   T0: Admin A lee trabajdor (activo=true), count embarques=0
    //   T0: Admin B crea embarque para ese trabajdor (ABIERTO)
    //   T1: Admin A update trabajdor (activo=false)
    //   Estado final: trabajdor inactivo con embarque abierto
    //
    // #474: la alta/reasignación física comparte la fila con FOR SHARE.
    // Bloquear ANTES del count serializa ambos órdenes sin impedir cierres.
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Trabajador" WHERE id = ${id} FOR UPDATE`
      const trabajador = await tx.trabajador.findUnique({ where: { id } })
      if (!trabajador) {
        throw new Error('TRABAJADOR_NOT_FOUND')
      }
      if (!trabajador.activo) {
        throw new Error('TRABAJADOR_YA_DESACTIVADO')
      }

      const embarquesActivos = await tx.embarque.count({
        where: { trabajadorId: id, estado: { in: ['ABIERTO', 'EN_RUTA'] } },
      })
      if (embarquesActivos > 0) {
        throw new Error(`EMBARQUES_ACTIVOS:${embarquesActivos}`)
      }

      return tx.trabajador.update({
        where: { id },
        data: { activo: false },
      })
    })

    logAudit({
      entidad: 'Trabajador',
      registroId: result.id,
      accion: 'DELETE',
      datos: { nombre: result.nombre, rol: result.rol },
      usuarioId: (authResult.user as { id?: string } | undefined)?.id,
    }).catch(() => {})

    publishRealtimeEvent('trabajador.deleted', result.id).catch(() => {})

    return apiSuccess({})
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === 'TRABAJADOR_NOT_FOUND') return apiError('Trabajador no encontrado', 404)
      if (error.message === 'TRABAJADOR_YA_DESACTIVADO') return apiError('El trabajador ya esta desactivado', 409)
      if (error.message.startsWith('EMBARQUES_ACTIVOS:')) {
        const count = error.message.split(':')[1]
        return apiError(
          `No se puede desactivar: tiene ${count} embarque(s) activo(s) (abierto o en ruta). Cierrellos primero.`,
          400
        )
      }
    }
    return apiError('Error eliminando trabajador')
  }
}
