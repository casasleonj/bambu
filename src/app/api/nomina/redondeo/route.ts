import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { formatZodError } from '@/lib/utils'
import { startOfDayBogota } from '@/lib/dates'
import { nominaQueCubre } from '@/lib/nomina-cobertura'
import { sueldosPendientesAl } from '@/lib/sueldos-pendientes'
import { calcularEntregaRedondeo, saldoRedondeoTrabajadorCentavos } from '@/lib/redondeo-pago'

/**
 * GET /api/nomina/redondeo?(nominaId=…|trabajadorId=…&fecha=YYYY-MM-DD)&metodo=… — vista previa (solo lectura) de lo que se
 * entrega al pagar una nómina o un sueldo (#1029 HU-06 parte 2). El efectivo se redondea a la centena con el saldo de redondeo
 * del trabajador aplicado; otros medios, exacto con el saldo aplicado. El pago lo recalcula y responde 409 si cambió algo.
 *
 * - `nominaId`: nómina PENDIENTE de Nómina › Pagar; `neto` es su total (exacto).
 * - `fecha`: sueldo que toca desde el Cierre. Si ya hay una nómina pendiente que cubre ese día se usa su total (`estimado`
 *   false); si no, el sueldo fijo (`estimado` true: al crear la nómina pueden aplicarse descuentos y el pago avisaría con 409).
 */
const Query = z.object({
  trabajadorId: z.string().min(1).optional(),
  nominaId: z.string().min(1).optional(),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (YYYY-MM-DD)').optional(),
  metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA']).default('EFECTIVO'),
}).refine((q) => (q.nominaId === undefined) !== (q.fecha === undefined), { message: 'Indica nominaId o fecha (solo uno)', path: ['nominaId'] })
  .refine((q) => q.fecha === undefined || q.trabajadorId !== undefined, { message: 'Con fecha se necesita trabajadorId', path: ['trabajadorId'] })

export async function GET(request: NextRequest) {
  const authResult = await requireRole(['ADMIN'])
  if (authResult instanceof Response) return authResult
  const sp = new URL(request.url).searchParams
  const parsed = Query.safeParse({
    trabajadorId: sp.get('trabajadorId') ?? undefined,
    nominaId: sp.get('nominaId') ?? undefined,
    fecha: sp.get('fecha') ?? undefined,
    metodo: sp.get('metodo') ?? undefined,
  })
  if (!parsed.success) return apiError(formatZodError(parsed.error), 400)
  const { nominaId, fecha, metodo } = parsed.data
  try {
    let netoCentavos: number
    let trabajadorId: string
    let estimado = false
    if (nominaId) {
      const n = await prisma.nomina.findUnique({ where: { id: nominaId }, select: { trabajadorId: true, estado: true, total: true } })
      if (!n || (parsed.data.trabajadorId !== undefined && n.trabajadorId !== parsed.data.trabajadorId)) return apiError('Nómina no encontrada', 404)
      trabajadorId = n.trabajadorId
      if (n.estado !== 'PENDIENTE') return apiError('La nómina ya no está pendiente', 409, { code: 'NOMINA_NO_PENDIENTE' })
      netoCentavos = Math.round(Number(n.total) * 100)
    } else {
      const dia = fecha as string
      trabajadorId = parsed.data.trabajadorId as string
      const cubre = await nominaQueCubre(prisma, trabajadorId, startOfDayBogota(dia))
      const pendiente = cubre ? await prisma.nomina.findUnique({ where: { id: cubre.id }, select: { estado: true, total: true } }) : null
      if (pendiente?.estado === 'PENDIENTE') {
        netoCentavos = Math.round(Number(pendiente.total) * 100)
      } else {
        const sueldo = (await sueldosPendientesAl(prisma, dia)).find((p) => p.trabajadorId === trabajadorId && p.fecha === dia)
        if (!sueldo) return apiError('Ese sueldo no está pendiente (ya se pagó o no corresponde a su frecuencia)', 409, { code: 'SUELDO_NO_PENDIENTE' })
        netoCentavos = Math.round(sueldo.monto * 100)
        estimado = true
      }
    }
    const saldoCentavos = await saldoRedondeoTrabajadorCentavos(prisma, trabajadorId)
    // Una nómina negativa no entrega dinero: se paga como antes, sin redondeo (igual que el servidor al pagar).
    const r = netoCentavos < 0
      ? { redondea: false, saldoAnteriorCentavos: saldoCentavos, objetivoCentavos: netoCentavos, entregadoCentavos: netoCentavos, ajusteCentavos: 0, saldoQuedaCentavos: saldoCentavos }
      : calcularEntregaRedondeo({ netoCentavos, saldoAnteriorCentavos: saldoCentavos, metodo })
    return apiSuccess({
      neto: netoCentavos / 100,
      estimado,
      redondeo: {
        metodo,
        redondea: r.redondea,
        saldoAnterior: r.saldoAnteriorCentavos / 100,
        objetivo: r.objetivoCentavos / 100,
        entregado: r.entregadoCentavos / 100,
        ajuste: r.ajusteCentavos / 100,
        saldoQueda: r.saldoQuedaCentavos / 100,
      },
    })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error calculando vista previa del redondeo de nómina:')
    return apiError('No se pudo calcular lo que se entrega', 500)
  }
}
