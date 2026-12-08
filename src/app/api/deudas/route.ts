import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { logAudit } from '@/lib/audit'
import { formatZodError } from '@/lib/utils'
import { DeudaCreateSchema } from '@/lib/validators'
import { ROLES } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'

export async function GET(request: NextRequest) {
  // FIX CRITICAL (C-SEC-5): Only ADMIN/CONTADOR can read deudas
  // Previously: requireAuth() only — any user could read worker debt PII (HR privacy)
  const authResult = await requireRole(['ADMIN', 'CONTADOR'])
  if (authResult instanceof Response) return authResult

  const { searchParams } = new URL(request.url)
  const trabajadorId = searchParams.get('trabajadorId')
  const pendiente = searchParams.get('pendiente')

  try {
    const where: Record<string, unknown> = {}
    if (trabajadorId) where.trabajadorId = trabajadorId
    if (pendiente === 'true') {
      where.montoPendiente = { gt: 0 }
    }

    const deudas = await prisma.deudaTrabajador.findMany({
      where,
      orderBy: [{ fecha: 'desc' }, { createdAt: 'desc' }],
      include: {
        trabajador: { select: { id: true, nombre: true, rol: true } },
        abonos: { orderBy: { fecha: 'desc' }, include: { registradoPor: { select: { nombre: true, username: true } } } },
        deducciones: { include: { nomina: { select: { id: true, fechaInicio: true, fechaFin: true, estado: true } }, pagoComision: { select: { id: true, fecha: true, fechaPagoReal: true } } } },
      },
    })

    // FIX: Prisma.Decimal serializa a string via toJSON() en NextResponse.json()
    // (Known Issue #1). montoOriginal/montoPendiente/abonos[].monto/
    // deducciones[].monto deben castearse a Number antes de responder, o el
    // cliente recibe "50000" en vez de 50000.
    return apiSuccess({
      deudas: deudas.map((d) => ({
        ...d,
        montoOriginal: Number(d.montoOriginal),
        montoPendiente: Number(d.montoPendiente),
        abonos: d.abonos.map((a) => ({ ...a, monto: Number(a.monto) })),
        deducciones: d.deducciones.map((x) => ({ ...x, monto: Number(x.monto) })),
      })),
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching deudas:')
    return apiError('Error fetching deudas', 500)
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const body = await request.json()
    const parsed = DeudaCreateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { trabajadorId, tipo, monto, descripcion, embarqueId, plazoNominas, porcentajePorNomina } = parsed.data
    // #569: sin plan elegido (ni nóminas ni %), la deuda nueva va a 1 día. Los adelantos de nómina conservan su regla (100 % en la siguiente).
    const plazoDias = parsed.data.plazoDias
      ?? (tipo !== 'ADELANTO_NOMINA' && plazoNominas === undefined && porcentajePorNomina === undefined ? 1 : null)

    const userId = (authResult as { user?: { id?: string } })?.user?.id

    const result = await prisma.$transaction(async (tx) => {
      const trabajador = await tx.trabajador.findUnique({
        where: { id: trabajadorId },
        select: { id: true, nombre: true, activo: true },
      })
      if (!trabajador) throw new Error('TRABAJADOR_NOT_FOUND')
      if (!trabajador.activo) throw new Error('TRABAJADOR_INACTIVO')

      const deuda = await tx.deudaTrabajador.create({
        data: {
          createdById: userId,
          trabajadorId,
          tipo,
          montoOriginal: monto,
          montoPendiente: monto,
          plazoNominas: plazoNominas ?? null,
          plazoDias,
          porcentajePorNomina: porcentajePorNomina ?? null,
          descripcion,
          embarqueId: embarqueId || null,
        },
        include: {
          trabajador: { select: { id: true, nombre: true, rol: true } },
        },
      })

      logAudit({
        entidad: 'DeudaTrabajador',
        registroId: deuda.id,
        accion: 'CREATE',
        datos: { trabajadorId, tipo, monto, descripcion },
        usuarioId: userId,
      }).catch(() => {})

      return deuda
    })

    // FIX: mismo Known Issue #1 -- castear Decimal a Number antes de responder.
    return apiSuccess({
      deuda: {
        ...result,
        montoOriginal: Number(result.montoOriginal),
        montoPendiente: Number(result.montoPendiente),
      },
    }, 201)
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown'
    logger.error({ err: msg }, 'Error creating deuda:')
    if (msg === 'TRABAJADOR_NOT_FOUND') return apiError('Trabajador no encontrado', 404)
    if (msg === 'TRABAJADOR_INACTIVO') return apiError('El trabajador esta inactivo', 400)
    return apiError('Error creando deuda', 500)
  }
}
