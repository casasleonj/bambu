import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { apiError } from '@/lib/api-response'
import { exigirLecturaConciliacion865, errorConciliacion865 } from '@/lib/fiado-conciliacion-api-865'

const extensiones: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' }

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await exigirLecturaConciliacion865()
  if (actor instanceof Response) return actor
  try {
    const { id } = await params
    const doc = await prisma.fiadoConciliacionSoporte.findUnique({ where: { id }, select: { contenido: true, mime: true } })
    if (!doc || !extensiones[doc.mime]) return apiError('Soporte no encontrado.', 404)
    return new Response(doc.contenido, { headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="soporte-conciliacion.' + extensiones[doc.mime] + '"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    } })
  } catch (e) { return errorConciliacion865(e) }
}
