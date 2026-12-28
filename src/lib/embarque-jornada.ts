import type { Prisma } from '@prisma/client'
import type { RangoFechasSemiabierto } from '@/lib/dates'

/** DATE en PostgreSQL: el calendario de Bogotá se representa a medianoche UTC. */
export function jornadaBogota(instante: Date): Date {
  return new Date(instante.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) + 'T00:00:00Z')
}

/** La proyección nueva usa la jornada real registrada; no inventa fechas históricas. */
export function filtroJornadaEmbarque(rango: RangoFechasSemiabierto): Prisma.EmbarqueWhereInput {
  const jornada = {
    ...(rango.gte ? { gte: jornadaBogota(rango.gte) } : {}),
    ...(rango.lt ? { lt: jornadaBogota(rango.lt) } : {}),
  }
  return { OR: [
    { jornadaDespacho: jornada },
    { jornadaDespacho: null, fecha: rango },
  ] }
}


/** Un viaje sin evidencia no se presenta como consecutivo del repartidor. */
export function etiquetaViajeJornada(e: { estado?: string; numeroViajeDia?: number | null }): string {
  if (e.numeroViajeDia != null) return `Embarque ${e.numeroViajeDia}`
  if (e.estado === 'ABIERTO') return 'Por despachar'
  if (e.estado === 'CANCELADO') return 'Sin número de viaje registrado'
  return 'Sin consecutivo registrado'
}
