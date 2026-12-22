/**
 * Helpers para manejo consistente de fechas en timezone America/Bogota.
 * NUNCA usar new Date('YYYY-MM-DD') directamente — siempre usar estos helpers.
 */

/**
 * Convierte un string YYYY-MM-DD a Date representando el inicio del día en Bogotá.
 * El Date resultante está en UTC pero representa 00:00:00-05:00.
 */
export function startOfDayInBogota(fechaStr: string): Date {
  return new Date(`${fechaStr}T00:00:00-05:00`)
}

/**
 * Convierte un string YYYY-MM-DD a Date representando el fin del día en Bogotá.
 */
export function endOfDayInBogota(fechaStr: string): Date {
  return new Date(`${fechaStr}T23:59:59.999-05:00`)
}

/**
 * Obtiene el string YYYY-MM-DD de hoy en Bogotá.
 */
export function todayInBogota(): string {
  return dayInBogota(new Date())
}

/**
 * Día calendario (YYYY-MM-DD) que le corresponde a un instante en Bogotá (UTC-5, sin DST).
 */
export function dayInBogota(instante: Date): string {
  const bogotaOffset = -5 * 60 * 60 * 1000
  return new Date(instante.getTime() + bogotaOffset).toISOString().split('T')[0]
}

/**
 * Construye el rango de fecha para queries Prisma.
 */
export function dateRangeForDay(fechaStr: string): { gte: Date; lt: Date } {
  const start = startOfDayInBogota(fechaStr)
  // #746: [inicio de hoy, inicio de mañana). El fin inclusivo de 23:59:59.999
  // no sirve con lt: excluiría el último milisegundo del día en Bogotá.
  const nextStart = new Date(start.getTime() + 86_400_000)
  return { gte: start, lt: nextStart }
}

/**
 * #746: rango semiabierto de días completos en Bogotá, [inicio de `desde`, inicio del día siguiente a `hasta`).
 * Para filtros desde/hasta sobre columnas `timestamptz`: un fin inclusivo 23:59:59.999 deja fuera lo guardado
 * en el último milisegundo del día (PostgreSQL guarda microsegundos).
 */
export function rangoDiasBogota(desde: string, hasta: string): { gte: Date; lt: Date } {
  return { gte: startOfDayInBogota(desde), lt: dateRangeForDay(hasta).lt }
}

/**
 * Obtiene la fecha/hora actual como Date, representando el momento exacto en Bogotá.
 * Equivalente a new Date() pero documenta explícitamente la zona horaria.
 */
export function nowInBogota(): Date {
  return new Date()
}
