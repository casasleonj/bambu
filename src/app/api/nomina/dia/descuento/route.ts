import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { formatZodError } from '@/lib/utils'
import { todayStringBogota } from '@/lib/dates'
import { calcularDescuentoDelPago } from '@/lib/descuento-deuda-db'
import { calcularEntregaRedondeo, saldoRedondeoTrabajadorCentavos } from '@/lib/redondeo-pago'

/**
 * GET /api/nomina/dia/descuento?trabajadorId=…&bruto=… — vista previa (solo lectura) del descuento de deudas que
 * se aplicará al pagar una comisión de `bruto` pesos (#569). El pago real lo recalcula el servidor y rechaza (409)
 * si la pantalla trae otro descuento. Mismos roles que el pago.
 *
 * #1029 HU-06: también devuelve el saldo de redondeo del trabajador y lo que se entregaría con `metodo` (EFECTIVO por defecto:
 * redondeado a la centena; otros medios: exacto con el saldo aplicado). El pago lo recalcula y responde 409 si cambió.
 */
const Query = z.object({
  trabajadorId: z.string().min(1),
  bruto: z.coerce.number().positive().max(100_000_000),
  metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA']).default('EFECTIVO'),
})

export async function GET(request: NextRequest) {
  const authResult = await requireRole(['ADMIN', 'CONTADOR'])
  if (authResult instanceof Response) return authResult
  const sp = new URL(request.url).searchParams
  const parsed = Query.safeParse({ trabajadorId: sp.get('trabajadorId'), bruto: sp.get('bruto'), metodo: sp.get('metodo') ?? undefined })
  if (!parsed.success) return apiError(formatZodError(parsed.error), 400)
  try {
    const brutoCentavos = Math.round(parsed.data.bruto * 100)
    const [v, saldoCentavos] = await Promise.all([
      calcularDescuentoDelPago(prisma, parsed.data.trabajadorId, brutoCentavos, todayStringBogota()),
      saldoRedondeoTrabajadorCentavos(prisma, parsed.data.trabajadorId),
    ])
    const r = calcularEntregaRedondeo({ netoCentavos: brutoCentavos - v.descuentoCentavos, saldoAnteriorCentavos: saldoCentavos, metodo: parsed.data.metodo })
    return apiSuccess({
      bruto: parsed.data.bruto,
      descuento: v.descuentoCentavos / 100,
      neto: Math.round(parsed.data.bruto * 100 - v.descuentoCentavos) / 100,
      vencidoSinCobrar: v.vencidoSinCobrarCentavos / 100,
      autorizacion: v.autorizacion,
      sinAutorizacionConDeuda: v.sinAutorizacionConDeuda,
      deudasConPlan: v.deudasConPlan,
      redondeo: {
        metodo: parsed.data.metodo,
        redondea: r.redondea,
        saldoAnterior: r.saldoAnteriorCentavos / 100,
        objetivo: r.objetivoCentavos / 100,
        entregado: r.entregadoCentavos / 100,
        ajuste: r.ajusteCentavos / 100,
        saldoQueda: r.saldoQuedaCentavos / 100,
      },
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error calculando vista previa del descuento:')
    return apiError('No se pudo calcular el descuento de deudas', 500)
  }
}
