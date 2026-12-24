import { NextRequest } from 'next/server'
import { z } from 'zod'
import { apiError } from '@/lib/api-response'
import { exigirAdminConciliacion865, respuestaPrivada865 } from '@/lib/fiado-conciliacion-api-865'
import { prisma } from '@/lib/prisma'
import { leerCandidatosConciliacion865 } from '@/lib/fiado-conciliacion-candidatos-865'

const consulta = z.object({
  facturaDestinoId: z.string().trim().min(1).max(160),
  desde: z.string().datetime({ offset: true }).optional(),
  hasta: z.string().datetime({ offset: true }).optional(),
}).refine(x => (!x.desde && !x.hasta) || (x.desde && x.hasta && Date.parse(x.desde) < Date.parse(x.hasta)))

export async function GET(req: NextRequest) {
  const actorId = await exigirAdminConciliacion865()
  if (actorId instanceof Response) return actorId
  const parsed = consulta.safeParse(Object.fromEntries(req.nextUrl.searchParams))
  if (!parsed.success) return apiError('Seleccione la factura y un período válido', 400)
  try {
    const { facturaDestinoId, desde, hasta } = parsed.data
    const resultado = await leerCandidatosConciliacion865(prisma, facturaDestinoId, desde && hasta
      ? { desde: new Date(desde), hasta: new Date(hasta) } : undefined)
    return respuestaPrivada865({ resultado })
  } catch {
    return apiError('No se pudo consultar el historial. Intente de nuevo.', 500)
  }
}
