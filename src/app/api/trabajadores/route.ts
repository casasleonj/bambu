import { WHERE_TRABAJADOR_REPARTO } from '@/lib/trabajador-reparto'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { TrabajadorCreateSchema, normalizeTrabajador } from '@/lib/validators'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { publishRealtimeEvent } from '@/lib/realtime'
import { conDeudaPendiente } from '@/lib/trabajadores-deuda'
import { datosPagoTrabajador } from '@/lib/trabajadores-auditoria'

export async function GET(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult)
  if (roleCheck instanceof Response) return roleCheck
  try {
    const { searchParams } = new URL(request.url)
    const rol = searchParams.get('rol')
    const activo = searchParams.get('activo')
    const usaMoto = searchParams.get('usaMoto')
    const paraReparto = searchParams.get('paraReparto') === 'true'

    const where: Record<string, unknown> = {}
    if (rol) where.rol = rol
    // #863: ampliar solo bajo opt-in explícito. Los selectores operativos
    // que omiten activo o piden true conservan el contrato anterior.
    if (activo === null || activo === 'true') {
      where.activo = true
    } else if (activo === 'false') {
      where.activo = false
    } else if (activo !== 'all') {
      return apiError('Filtro activo inválido. Usa true, false o all.', 400)
    }
    if (usaMoto !== null) {
      where.usaMoto = usaMoto === 'true'
    }

    const userRole = (authResult.user as { role?: string } | undefined)?.role
    const trabajadores = await prisma.trabajador.findMany({
      where: paraReparto ? { AND: [where, WHERE_TRABAJADOR_REPARTO] } : where,
      orderBy: { nombre: 'asc' },
      ...(userRole === ROLES.ADMIN ? { include: { user: { select: { username: true } } } } : {}),
    })
    // #566: la deuda pendiente solo se expone a quien ya puede ver deudas
    // (ADMIN, CONTADOR y ASISTENTE; el detalle vive en /api/trabajadores/[id]/deudas-pendientes). Un fallo del cálculo no tumba la lista.
    const puedeVerDeudas = userRole === ROLES.ADMIN || userRole === ROLES.CONTADOR || userRole === ROLES.ASISTENTE
    return apiSuccess({
      trabajadores: puedeVerDeudas ? await conDeudaPendiente(trabajadores) : trabajadores,
      ...(activo === 'all' ? { incluyeDesactivados: true } : {}),
    })
  } catch (_error) {
    return apiError('Error cargando trabajadores')
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole('ADMIN')
  if (roleCheck instanceof Response) return roleCheck
  try {
    const body = await request.json()
    const parsed = TrabajadorCreateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError('Datos invalidos', 400, { formErrors: [formatZodError(parsed.error)] })
    }

    const raw = parsed.data
    const data = normalizeTrabajador(raw)

    const trabajador = await prisma.$transaction(async tx => {
      const creado = await tx.trabajador.create({
      data: {
        nombre: data.nombre,
        rol: data.rol,
        tipoPago: data.tipoPago ?? 'FIJO',
        usaMoto: data.usaMoto ?? false,
        capacidadKg: data.capacidadKg ?? 500,
        comPacaAgua: data.comPacaAgua ?? 0,
        comPacaHielo: data.comPacaHielo ?? 0,
        comBotellon: data.comBotellon ?? 0,
        comRepartAgua: data.comRepartAgua ?? 0,
        comRepartHielo: data.comRepartHielo ?? 0,
        comRepartBotellon: data.comRepartBotellon ?? 0,
        salarioFijo: data.salarioFijo ?? 0,
        frecuenciaPago: data.frecuenciaPago ?? null,
        diasPago: data.diasPago ?? [],
        frecuenciaDesde: data.frecuenciaPago ? new Date() : null,
        pagoFueraDeCaja: data.pagoFueraDeCaja ?? false,
        telefono: data.telefono,
      },
      })
      await logAudit({
        entidad: 'Trabajador', registroId: creado.id, accion: 'CREATE',
        datos: { nombre: creado.nombre, rol: creado.rol, despues: datosPagoTrabajador(creado),
          vigenteDesde: creado.createdAt.toISOString() },
        usuarioId: (authResult.user as { id?: string } | undefined)?.id,
      }, tx)
      return creado
    })

    publishRealtimeEvent('trabajador.created', trabajador.id).catch(() => {})

    return apiSuccess({ trabajador }, 201)
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error creating trabajador:')
    return apiError('Error creando trabajador')
  }
}
