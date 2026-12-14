import { NextRequest } from 'next/server'
import { renderToBuffer } from '@react-pdf/renderer'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-check'
import { apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { startOfDayInBogota } from '@/lib/date-helpers'
import { construirReporteJefes, cierreGuardadoDesdeFila } from '@/lib/reporte-jefes'
import { leerCobrosPostCierre } from '@/lib/cobros-post-cierre'
import { ReporteJefesPdf } from '@/lib/reporte-jefes-pdf'

export const runtime = 'nodejs'

const FECHA = /^\d{4}-\d{2}-\d{2}$/

/**
 * #1183: PDF del Reporte Jefes de un día CERRADO. Sale del corte guardado (`CierreDia` + su `reporte`) con la misma
 * función que la pantalla; no recalcula ni escribe nada. Solo lectura: descargar o reenviar no cambia el cierre.
 * #1222 fase 2: la página 04 (después del cierre) se lee en vivo al generar; tampoco escribe nada.
 * Roles: los que cierran o consultan la caja (ADMIN, ASISTENTE, CONTADOR).
 */
export async function GET(request: NextRequest) {
  const authResult = await requireRole(['ADMIN', 'ASISTENTE', 'CONTADOR'])
  if (authResult instanceof Response) return authResult

  const fecha = request.nextUrl.searchParams.get('fecha') ?? ''
  if (!FECHA.test(fecha) || new Date(`${fecha}T00:00:00Z`).toISOString().slice(0, 10) !== fecha) {
    return apiError('Fecha inválida. Usa el formato AAAA-MM-DD.', 400)
  }
  try {
    const fila = await prisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(fecha) } })
    if (!fila) return apiError('Ese día no tiene un cierre guardado.', 404)
    // #1222 fase 2: página 04 con lo que entró después del cierre, como está al generar el PDF (misma lectura que la pantalla).
    const inicio = startOfDayInBogota(fecha)
    const postCierre = await leerCobrosPostCierre(prisma, {
      horaCierre: fila.horaCierre ?? fila.createdAt,
      finDia: new Date(inicio.getTime() + 86_400_000),
    })
    const reporte = construirReporteJefes(cierreGuardadoDesdeFila(fila, fecha), postCierre)
    const buffer = await renderToBuffer(ReporteJefesPdf({ reporte }))
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${reporte.archivo}"`,
        // Cifras de caja y nombres del personal: nunca en caché compartida.
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    logger.error({ err: error, fecha }, 'reporte-jefes: no se pudo generar el PDF')
    return apiError('No se pudo generar el PDF del Reporte Jefes.', 500)
  }
}
