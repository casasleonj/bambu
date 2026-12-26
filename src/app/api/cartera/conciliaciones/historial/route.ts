import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { apiError } from '@/lib/api-response'
import { exigirLecturaConciliacion865, respuestaPrivada865, errorConciliacion865 } from '@/lib/fiado-conciliacion-api-865'

export async function GET(req: NextRequest) {
  const actor = await exigirLecturaConciliacion865()
  if (actor instanceof Response) return actor
  const cursor = z.string().min(1).max(160).optional().safeParse(req.nextUrl.searchParams.get('cursor') ?? undefined)
  if (!cursor.success) return apiError('Consulta inválida.', 400)
  try {
    const filas = await prisma.fiadoConciliacion.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 31,
      ...(cursor.data ? { cursor: { id: cursor.data }, skip: 1 } : {}),
      select: { id: true, createdAt: true, monto: true, pendienteRevisionR1: true, pendienteRevisionR2: true, caso: { select: { id: true, estado: true, trabajador: { select: { nombre: true, activo: true } } } },
        facturaOrigen: { select: { id: true, numero: true } }, facturaDestino: { select: { id: true, numero: true } },
        soportes: { select: { id: true, tipo: true, referencia: true }, orderBy: { tipo: 'asc' } } },
    })
    return respuestaPrivada865({ items: filas.slice(0,30), siguiente: filas.length > 30 ? filas[29].id : null })
  } catch (e) { return errorConciliacion865(e) }
}
