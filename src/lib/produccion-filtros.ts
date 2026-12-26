// #630 F4A · filtros del historial de producción. Pura: no toca la base; el handler hace la consulta.
import type { Prisma } from '@prisma/client'
import { inicioDiaSiguienteBogota, startOfDayBogota } from '@/lib/dates'

export const MAX_DIAS_HISTORIAL_PRODUCCION = 93
const TURNOS = ['MANANA', 'TARDE', 'NOCHE', 'JORNADA'] as const
const DIA = /^\d{4}-\d{2}-\d{2}$/

type Resultado = { ok: true; where: Prisma.ProduccionWhereInput & { fecha: { gte: Date; lt: Date } } } | { ok: false; error: string }

const diaValido = (v: string) => DIA.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00-05:00`))
  && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v

/**
 * `fecha` (un día) o `desde`/`hasta` (rango inclusivo, días de Bogotá) y, opcionales, `trabajadorId` y `turno`.
 * Sin parámetros de fecha: solo hoy, como hasta ahora.
 */
export function construirFiltroProduccion(params: URLSearchParams, hoy: string): Resultado {
  const fecha = params.get('fecha')
  const desdeP = params.get('desde')
  const hastaP = params.get('hasta')
  if (fecha && (desdeP || hastaP)) return { ok: false, error: 'Usa `fecha` o `desde`/`hasta`, no ambos' }

  let desde: string, hasta: string
  if (fecha) { desde = hasta = fecha }
  else if (desdeP || hastaP) { desde = desdeP ?? hastaP!; hasta = hastaP ?? (desdeP ? hoy : desde) }
  else { desde = hasta = hoy }
  if (!diaValido(desde) || !diaValido(hasta)) return { ok: false, error: 'Fecha inválida (YYYY-MM-DD)' }
  if (desde > hasta) return { ok: false, error: '`desde` no puede ser posterior a `hasta`' }
  const dias = (Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 86_400_000 + 1
  if (dias > MAX_DIAS_HISTORIAL_PRODUCCION) return { ok: false, error: `El rango no puede superar ${MAX_DIAS_HISTORIAL_PRODUCCION} días` }

  const turno = params.get('turno')
  if (turno && !(TURNOS as readonly string[]).includes(turno)) return { ok: false, error: 'Turno inválido' }
  const trabajadorId = params.get('trabajadorId')

  return {
    ok: true,
    where: {
      // #746: [00:00 de desde, 00:00 del día siguiente a hasta).
      fecha: { gte: startOfDayBogota(desde), lt: inicioDiaSiguienteBogota(hasta) },
      ...(trabajadorId ? { trabajadorId } : {}),
      ...(turno ? { turno: turno as (typeof TURNOS)[number] } : {}),
    },
  }
}
