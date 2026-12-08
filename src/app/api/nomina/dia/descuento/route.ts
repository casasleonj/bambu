import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { formatZodError } from '@/lib/utils'
import { todayStringBogota } from '@/lib/dates'
import { calcularDescuentoDelPago } from '@/lib/descuento-deuda-db'

/**
 * GET /api/nomina/dia/descuento?trabajadorId=…&bruto=… — vista previa (solo lectura) del descuento de deudas que
 * se aplicará al pagar una comisión de `bruto` pesos (#569). El pago real lo recalcula el servidor y rechaza (409)
 * si la pantalla trae otro descuento. Mismos roles que el pago.
 */
const Query = z.object({ trabajadorId: z.string().min(1), bruto: z.coerce.number().positive().max(100_000_000) })

export async function GET(request: NextRequest) {
  const authResult = await requireRole(['ADMIN', 'CONTADOR'])
  if (authResult instanceof Response) return authResult
  const sp = new URL(request.url).searchParams
  const parsed = Query.safeParse({ trabajadorId: sp.get('trabajadorId'), bruto: sp.get('bruto') })
  if (!parsed.success) return apiError(formatZodError(parsed.error), 400)
  try {
    const v = await calcularDescuentoDelPago(prisma, parsed.data.trabajadorId, Math.round(parsed.data.bruto * 100), todayStringBogota())
    return apiSuccess({
      bruto: parsed.data.bruto,
      descuento: v.descuentoCentavos / 100,
      neto: Math.round(parsed.data.bruto * 100 - v.descuentoCentavos) / 100,
      vencidoSinCobrar: v.vencidoSinCobrarCentavos / 100,
      autorizacion: v.autorizacion,
      sinAutorizacionConDeuda: v.sinAutorizacionConDeuda,
      deudasConPlan: v.deudasConPlan,
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error calculando vista previa del descuento:')
    return apiError('No se pudo calcular el descuento de deudas', 500)
  }
}
