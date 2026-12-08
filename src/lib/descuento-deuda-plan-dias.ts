/**
 * #569: descuento automático de deudas del trabajador al pagarle (comisión diaria o nómina).
 *
 * Función pura, en centavos enteros. Reglas aprobadas por el PO:
 *  - Plan en días: cuota = montoOriginal / plazoDias; cada día transcurrido (el de creación cuenta) devenga una cuota; la
 *    última lleva el residuo. Lo devengado y no cobrado se acumula como vencido.
 *  - El descuento sale de lo AUTORIZADO por el trabajador (30/40/50 % del bruto liquidado en ese pago). Sin autorización, 0.
 *  - Nunca más del 50 % del bruto, ni de lo exigible, ni del saldo pendiente de cada deuda.
 *  - Orden FIFO por fecha de creación. Una cuota del plan no se anticipa.
 */

export const PORCENTAJES_AUTORIZABLES = [30, 40, 50] as const
export const TOPE_CONJUNTO_PORCENTAJE = 50

export interface DeudaPlanDias {
  id: string
  montoOriginalCentavos: number
  montoPendienteCentavos: number
  plazoDias: number
  /** Día de Bogotá (YYYY-MM-DD) en que nació la deuda. */
  diaInicio: string
  createdAt: Date
}

export interface DeduccionPlanDias {
  deudaId: string
  montoCentavos: number
}

export interface ResultadoDescuentoPlanDias {
  descuentoCentavos: number
  deducciones: DeduccionPlanDias[]
  /** Exigible total antes del tope (lo que el plan pedía cobrar hoy). */
  exigibleCentavos: number
  /** Parte del exigible que no se pudo cobrar por el tope y queda vencida. */
  vencidoSinCobrarCentavos: number
  topeCentavos: number
}

const MS_DIA = 86_400_000

/** Días enteros entre dos fechas YYYY-MM-DD (mismo huso: se interpretan en UTC, solo para diferencia). */
export function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / MS_DIA)
}

/** Lo devengado del plan al día `hoy`: cuotas iguales en pesos enteros (centavos), la última con el residuo. */
export function devengadoCentavos(d: Pick<DeudaPlanDias, 'montoOriginalCentavos' | 'plazoDias' | 'diaInicio'>, hoy: string): number {
  const transcurridos = diasEntre(d.diaInicio, hoy)
  if (transcurridos < 0) return 0
  const cuotas = Math.min(d.plazoDias, transcurridos + 1)
  if (cuotas >= d.plazoDias) return d.montoOriginalCentavos
  // Pesos enteros cuando el monto lo es (lo habitual); si trae centavos, se reparte en centavos. Las primeras `r` cuotas llevan +1.
  const unidad = d.montoOriginalCentavos % 100 === 0 ? 100 : 1
  const total = d.montoOriginalCentavos / unidad
  const q = Math.floor(total / d.plazoDias)
  const r = total % d.plazoDias
  return (cuotas * q + Math.min(cuotas, r)) * unidad
}

export function exigibleCentavos(d: DeudaPlanDias, hoy: string): number {
  const cobrado = d.montoOriginalCentavos - d.montoPendienteCentavos
  return Math.max(0, Math.min(d.montoPendienteCentavos, devengadoCentavos(d, hoy) - cobrado))
}

export function calcularDescuentoPlanDias(input: {
  brutoCentavos: number
  /** 0 si no hay autorización vigente. */
  porcentaje: number
  deudas: readonly DeudaPlanDias[]
  hoy: string
}): ResultadoDescuentoPlanDias {
  const pct = Math.min(Math.max(0, input.porcentaje), TOPE_CONJUNTO_PORCENTAJE)
  const topeCentavos = pct > 0 && input.brutoCentavos > 0 ? Math.floor((input.brutoCentavos * pct) / 100 / 100) * 100 : 0
  const ordenadas = [...input.deudas].sort((a, b) => a.diaInicio.localeCompare(b.diaInicio) || a.createdAt.getTime() - b.createdAt.getTime())
  let exigibleTotal = 0
  let restante = topeCentavos
  const deducciones: DeduccionPlanDias[] = []
  for (const d of ordenadas) {
    const exigible = exigibleCentavos(d, input.hoy)
    if (exigible <= 0) continue
    exigibleTotal += exigible
    const monto = Math.min(exigible, restante)
    if (monto <= 0) continue
    deducciones.push({ deudaId: d.id, montoCentavos: monto })
    restante -= monto
  }
  const descuentoCentavos = deducciones.reduce((s, d) => s + d.montoCentavos, 0)
  return { descuentoCentavos, deducciones, exigibleCentavos: exigibleTotal, vencidoSinCobrarCentavos: exigibleTotal - descuentoCentavos, topeCentavos }
}
