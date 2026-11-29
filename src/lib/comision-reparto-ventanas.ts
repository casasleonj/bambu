import { planificarVentanasReparto, type RangoJornadas } from './comision-reparto-corte'
import { fuentesRepartoCuadran, resumirRepartoHistorico, type JornadaReparto } from './comision-reparto-historico'
import type { FuenteComision, RevisionComision } from './comision-repartidor-calculo'
import type { VersionTarifa } from './comision-tarifa-version'

interface LecturaFuentes {
  fuentes: FuenteComision[]
  revisiones: RevisionComision[]
}

interface LecturaVentana extends RangoJornadas {
  jornadas: readonly JornadaReparto[]
  canonico: LecturaFuentes
}

interface LecturaPrevia extends RangoJornadas, LecturaFuentes {}

const mismoRango = (a: RangoJornadas, b: RangoJornadas) => a.desde === b.desde && a.hasta === b.hasta

/** Ensayo puro, no consulta BD ni emite saldo pagable.
 * Los insumos deben provenir del mismo snapshot en una futura integración.
 * El segmento previo solo aporta identidades y unidades, nunca una tarifa inferida.
 */
export function simularRepartoPorVentanas(input: {
  trabajadorId: string
  desde: string
  hasta: string
  corte: string
  versiones: readonly VersionTarifa[]
  previo: LecturaPrevia | null
  ventanas: readonly LecturaVentana[]
  periodoCanonico: LecturaFuentes
}) {
  const { trabajadorId, desde, hasta, corte, versiones, previo, ventanas, periodoCanonico } = input
  if (!trabajadorId.trim()) throw new Error('Trabajador requerido')
  const plan = planificarVentanasReparto(desde, hasta, corte)
  if ((plan.previo === null) !== (previo === null)
    || (plan.previo && previo && !mismoRango(plan.previo, previo))) throw new Error('Segmento previo incorrecto')
  if (plan.ventanas.length !== ventanas.length
    || plan.ventanas.some((v, i) => !mismoRango(v, ventanas[i]))) throw new Error('Cobertura de ventanas incorrecta')

  const resultados = ventanas.map(v =>
    resumirRepartoHistorico(trabajadorId, v.desde, v.hasta, v.jornadas, versiones, v.canonico))
  const fuentesCuadran = fuentesRepartoCuadran(
    [...(previo?.fuentes ?? []), ...resultados.flatMap(v => v.jornadas.flatMap(j => j.fuentes))],
    periodoCanonico.fuentes,
  )
  const centavos = resultados.reduce((s, v) => s + Math.round((v.totalCandidato ?? 0) * 100), 0)
  const posteriorConciliable = fuentesCuadran
    && periodoCanonico.revisiones.length === 0
    && (previo?.revisiones.length ?? 0) === 0
    && resultados.every(v => v.conciliable && v.totalCandidato !== null)
    && Number.isSafeInteger(centavos)
  const totalPosteriorCandidato = posteriorConciliable && resultados.length > 0 ? centavos / 100 : null
  return {
    modo: 'SIMULACION_NO_LIQUIDABLE' as const,
    liquidable: false as const,
    trabajadorId, desde, hasta, corte,
    previo, ventanas: resultados, fuentesCuadran, posteriorConciliable,
    totalPosteriorCandidato,
    // Ni siquiera un previo sin actividad certifica el saldo histórico o su pago.
    totalPeriodoCandidato: previo === null ? totalPosteriorCandidato : null,
  }
}
