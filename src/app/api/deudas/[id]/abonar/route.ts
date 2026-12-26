import { publishRealtimeEvent } from '@/lib/realtime'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { logAudit } from '@/lib/audit'
import { formatZodError } from '@/lib/utils'
import { AbonoDeudaSchema } from '@/lib/validators'
import { ROLES } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { startOfDayBogota, todayStringBogota } from '@/lib/dates'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck

  const { id } = await params
  const userId = (authResult as { user?: { id?: string } })?.user?.id

  try {
    const body = await request.json()
    const parsed = AbonoDeudaSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }

    const { monto, nota, metodo } = parsed.data

    const result = await prisma.$transaction(async (tx) => {
      // #570: el efectivo entra a la caja del día de hoy; si hoy ya está cerrado no puede sumarse a un cierre guardado.
      // Misma exclusión que el cierre y el pago de comisión (lock CIERRE por día).
      if (metodo === 'EFECTIVO') {
        const hoy = startOfDayBogota(todayStringBogota())
        await acquireAdvisoryLockTx(tx, 'CIERRE', hoy.toISOString())
        const cerrado = await tx.cierreDia.findUnique({ where: { fecha: hoy }, select: { id: true } })
        if (cerrado) throw new Error('DIA_CERRADO')
      }
      const existente = await tx.deudaTrabajador.findUnique({ where: { id }, select: { trabajadorId: true } })
      if (!existente) throw new Error('DEUDA_NOT_FOUND')
      // #569: mismo bloqueo que el descuento al pagar; sin él un abono y un descuento simultáneos podían dejar la deuda en negativo.
      await acquireAdvisoryLockTx(tx, 'DEUDA_TRABAJADOR', existente.trabajadorId)
      const deuda = await tx.deudaTrabajador.findUnique({
        where: { id },
        include: { trabajador: { select: { id: true, nombre: true } } },
      })
      if (!deuda) throw new Error('DEUDA_NOT_FOUND')

      const montoPendienteActual = Number(deuda.montoPendiente)
      if (monto > montoPendienteActual) {
        throw new Error(`El abono (${monto}) excede la deuda pendiente (${montoPendienteActual})`)
      }

      const nuevoPendiente = montoPendienteActual - monto

      // Create abono record
      const abono = await tx.abonoDeuda.create({
        data: {
          deudaId: id,
          monto,
          nota: nota || null,
          metodo,
          registradoPorId: userId ?? null,
        },
      })

      // Update deuda
      const updatedDeuda = await tx.deudaTrabajador.update({
        where: { id },
        data: {
          montoPendiente: nuevoPendiente,
        },
        include: {
          trabajador: { select: { id: true, nombre: true, rol: true } },
        },
      })

      logAudit({
        entidad: 'AbonoDeuda',
        registroId: abono.id,
        accion: 'CREATE',
        datos: { deudaId: id, monto, metodo, nuevoPendiente },
        usuarioId: userId,
      }).catch(() => {})

      return { abono, deuda: updatedDeuda }
    })

    if (result.abono.metodo === 'EFECTIVO') void publishRealtimeEvent('caja.updated', 'efectivo').catch(() => {})
    // FIX: Known Issue #1 -- Prisma.Decimal serializa a string via toJSON().
    return apiSuccess({
      abono: { ...result.abono, monto: Number(result.abono.monto) },
      deuda: {
        ...result.deuda,
        montoOriginal: Number(result.deuda.montoOriginal),
        montoPendiente: Number(result.deuda.montoPendiente),
      },
    }, 201)
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown'
    logger.error({ err: msg }, 'Error abonando deuda:')
    if (msg === 'DEUDA_NOT_FOUND') return apiError('Deuda no encontrada', 404)
    if (msg === 'DIA_CERRADO') return apiError('El día de hoy ya está cerrado: un abono en efectivo no puede sumarse a la caja. Pide a un administrador que lo registre al reabrir el día, o abona por transferencia.', 409)
    if (msg.startsWith('El abono')) return apiError(msg, 400)
    return apiError('Error registrando abono', 500)
  }
}
