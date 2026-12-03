/**
 * #1060 · D10 (diseño A3, maqueta aprobada el 2-dic-2026): lógica pura de los días del cobro de fiados vencidos.
 * No toca base de datos, cron ni dinero: solo decide en qué fase está una promesa de pago vencida.
 *
 * Día 0: vence la promesa. Día 7: se crea la tarea de cobro. Día 14: se escala a los dueños.
 * Renovación: una sola vez, hasta 7 días más, sobre la fecha vigente.
 * Traslado: solo con uno de los motivos categorizados de la maqueta.
 */

export const DIA_MS = 24 * 60 * 60 * 1000

export const DIA_TAREA_COBRO = 7
export const DIA_ESCALA_DUENOS = 14
export const MAX_RENOVACIONES = 1
export const DIAS_MAX_RENOVACION = 7

export const MOTIVOS_TRASLADO = [
  'NO_COBRO_REPARTIDOR',
  'NO_AVISO_ADMINISTRACION',
  'OTRO',
] as const
export type MotivoTraslado = (typeof MOTIVOS_TRASLADO)[number]

export type FaseCobro = 'VIGENTE' | 'VENCIDA' | 'TAREA_COBRO' | 'ESCALAR_DUENOS'

/** Días completos transcurridos desde el vencimiento (0 si aún no vence). */
export function diasDesdeVencimiento(vencimiento: Date, ahora: Date): number {
  const diff = ahora.getTime() - vencimiento.getTime()
  if (diff <= 0) return 0
  return Math.floor(diff / DIA_MS)
}

/** Fase del cobro según los días desde el vencimiento vigente. */
export function faseCobro(vencimiento: Date, ahora: Date): FaseCobro {
  if (ahora.getTime() <= vencimiento.getTime()) return 'VIGENTE'
  const dias = diasDesdeVencimiento(vencimiento, ahora)
  if (dias >= DIA_ESCALA_DUENOS) return 'ESCALAR_DUENOS'
  if (dias >= DIA_TAREA_COBRO) return 'TAREA_COBRO'
  return 'VENCIDA'
}

export type ResultadoRenovacion =
  | { ok: true; nuevoVencimiento: Date }
  | { ok: false; motivo: 'LIMITE_RENOVACIONES' | 'FECHA_NO_FUTURA' | 'EXCEDE_7_DIAS' }

/**
 * Renovación de la promesa: una sola vez y hasta 7 días más sobre el vencimiento vigente.
 * La nueva fecha debe ser futura y no pasar de vencimiento + 7 días.
 */
export function renovarPromesa(
  vencimientoVigente: Date,
  nuevaFecha: Date,
  renovacionesPrevias: number,
  ahora: Date,
): ResultadoRenovacion {
  if (renovacionesPrevias >= MAX_RENOVACIONES) return { ok: false, motivo: 'LIMITE_RENOVACIONES' }
  if (nuevaFecha.getTime() <= ahora.getTime()) return { ok: false, motivo: 'FECHA_NO_FUTURA' }
  const tope = vencimientoVigente.getTime() + DIAS_MAX_RENOVACION * DIA_MS
  if (nuevaFecha.getTime() > tope) return { ok: false, motivo: 'EXCEDE_7_DIAS' }
  return { ok: true, nuevoVencimiento: nuevaFecha }
}

/** Un traslado solo puede hacerse con un motivo categorizado de la lista aprobada. */
export function esMotivoTrasladoValido(motivo: string): motivo is MotivoTraslado {
  return (MOTIVOS_TRASLADO as readonly string[]).includes(motivo)
}
