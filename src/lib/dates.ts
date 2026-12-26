const TIMEZONE = 'America/Bogota'

export function getTodayRange(): { startOfDay: Date; endOfDay: Date } {
  const now = new Date()
  const colombiaDate = now.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
  const startOfDay = new Date(colombiaDate + 'T00:00:00-05:00')
  const endOfDay = new Date(colombiaDate + 'T23:59:59.999-05:00')
  return { startOfDay, endOfDay }
}

export function getDateRange(start: string, end: string): { startDate: Date; endDate: Date } {
  return {
    startDate: new Date(start + 'T00:00:00-05:00'),
    endDate: new Date(end + 'T23:59:59.999-05:00'),
  }
}

export function getYesterdayRange(): { startOfDay: Date; endOfDay: Date } {
  const now = new Date()
  now.setDate(now.getDate() - 1)
  const colombiaDate = now.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
  const startOfDay = new Date(colombiaDate + 'T00:00:00-05:00')
  const endOfDay = new Date(colombiaDate + 'T23:59:59.999-05:00')
  return { startOfDay, endOfDay }
}

export function getTodayString(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: TIMEZONE })
}

/**
 * FIX Fase 2 §3.3: helper unificado para "hoy en Bogotá" como string YYYY-MM-DD.
 * Reemplaza versiones naive con `setHours()` en el código de dominio.
 * `date-helpers.ts:todayInBogota()` también existe pero usa math manual;
 * este es la versión canónica.
 */
export function todayStringBogota(): string {
  return getTodayString()
}

/**
 * #1094: día anterior como string YYYY-MM-DD, con aritmética de fecha real.
 *
 * Restar 1 al número de día del string (`replace(/\d{2}$/, d => d-1)`) produce
 * «2026-12-00» el día 1 de cada mes, que es un `Invalid Date`. La cuenta se
 * hace aquí, sobre una fecha UTC a medianoche, donde el calendario resuelve
 * el cambio de mes y de año solo.
 */
export function yesterdayStringBogota(): string {
  const [anio, mes, dia] = getTodayString().split('-').map(Number)
  return new Date(Date.UTC(anio, mes - 1, dia - 1)).toISOString().slice(0, 10)
}

/**
 * QA de #1313: hora de un embarque a partir de un input type="time" («HH:MM») y el día del embarque, en
 * hora de Bogotá. `new Date("14:30")` es Invalid Date. Una fecha completa (ISO) se respeta. null si el
 * valor no es una hora ni una fecha válida.
 */
export function horaDelDiaBogota(valor: string, dia: Date): Date | null {
  const hhmm = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(valor.trim())
  if (hhmm) {
    const diaStr = dia.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
    return new Date(`${diaStr}T${hhmm[1]}:${hhmm[2]}:00-05:00`)
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(valor.trim())) return null
  const d = new Date(valor)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * FIX Fase 2 §3.3: inicio del día en Bogotá a partir de un string YYYY-MM-DD.
 * Si no se pasa fecha, usa hoy en Bogotá.
 */
export function startOfDayBogota(fechaStr?: string): Date {
  const dateStr = fechaStr || getTodayString()
  return new Date(`${dateStr}T00:00:00-05:00`)
}

/**
 * FIX Fase 2 §3.3: fin del día en Bogotá a partir de un string YYYY-MM-DD.
 */
export function endOfDayBogota(fechaStr?: string): Date {
  const dateStr = fechaStr || getTodayString()
  return new Date(`${dateStr}T23:59:59.999-05:00`)
}

/**
 * #746: 00:00 en Bogotá del día siguiente a `fechaStr` (hoy si se omite). Es el límite `lt` del día: con
 * `lte endOfDayBogota` (23:59:59.999) se pierde lo guardado en el último milisegundo, porque PostgreSQL
 * guarda microsegundos.
 */
export function inicioDiaSiguienteBogota(fechaStr?: string): Date {
  return new Date(startOfDayBogota(fechaStr).getTime() + 86_400_000)
}

/**
 * #746: convierte un fin inclusivo en milisegundos (p. ej. `endOfDayBogota`, 23:59:59.999) en el límite `lt`
 * equivalente, que además incluye los microsegundos de ese último milisegundo.
 */
export function limiteExclusivo(finInclusivo: Date): Date {
  return new Date(finInclusivo.getTime() + 1)
}

function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  if (isNaN(d.getTime()) || d.toISOString().split('T')[0] !== value) return false
  return true
}

/**
 * Valida un string YYYY-MM-DD y devuelve `fallback` si es inválido o vacío.
 * Mismo round-trip que `validators.ts` para detectar fechas inexistentes
 * (ej: 2025-02-30 → 2025-03-02 en JS Date).
 */
export function parseDateParam(value: string | undefined | null, fallback: string): string {
  if (typeof value !== 'string' || value.trim() === '') return fallback
  const trimmed = value.trim()
  return isValidDateString(trimmed) ? trimmed : fallback
}

/**
 * #746: filtro Prisma semiabierto de días completos en Bogotá, [00:00 de `desde`, 00:00 del día siguiente a
 * `hasta`). Usar en consultas a columnas `timestamptz`: el fin inclusivo 23:59:59.999 de `buildDateRangeFilter`
 * deja fuera lo guardado en el último milisegundo del día (PostgreSQL guarda microsegundos).
 * Mismas reglas de validación y rangos parciales que `buildDateRangeFilter`.
 */
export type RangoFechasSemiabierto = { gte?: Date; lt?: Date }

export function rangoFechasBogota(
  desde?: string | null,
  hasta?: string | null
): RangoFechasSemiabierto | undefined {
  const validDesde = typeof desde === 'string' && desde.trim() !== '' && isValidDateString(desde.trim())
  const validHasta = typeof hasta === 'string' && hasta.trim() !== '' && isValidDateString(hasta.trim())
  if (!validDesde && !validHasta) return undefined

  const filter: RangoFechasSemiabierto = {}
  if (validDesde) filter.gte = startOfDayBogota(desde!.trim())
  if (validHasta) filter.lt = new Date(startOfDayBogota(hasta!.trim()).getTime() + 86_400_000)
  return filter
}

export type DateRangeFilter = { gte?: Date; lte?: Date }

/**
 * Construye un filtro Prisma >=/<= a partir de fechas opcionales `desde`/`hasta`
 * en zona Bogotá. Soporta rangos parciales (solo desde, solo hasta) y devuelve
 * `undefined` si no hay ninguna fecha válida.
 *
 * Uso típico:
 *   where: { fecha: buildDateRangeFilter(desde, hasta) }
 */
export function buildDateRangeFilter(
  desde?: string | null,
  hasta?: string | null
): DateRangeFilter | undefined {
  const validDesde = typeof desde === 'string' && desde.trim() !== '' && isValidDateString(desde.trim())
  const validHasta = typeof hasta === 'string' && hasta.trim() !== '' && isValidDateString(hasta.trim())
  if (!validDesde && !validHasta) return undefined

  const filter: DateRangeFilter = {}
  if (validDesde) filter.gte = startOfDayBogota(desde!.trim())
  if (validHasta) filter.lte = endOfDayBogota(hasta!.trim())
  return filter
}

export function getNextBusinessDay(date: Date = new Date()): Date {
  const tomorrow = new Date(date)
  tomorrow.setDate(tomorrow.getDate() + 1)
  while (tomorrow.getDay() === 0) {
    tomorrow.setDate(tomorrow.getDate() + 1)
  }
  return tomorrow
}

export function getFechaOffset(dias: number): string {
  const d = new Date()
  d.setDate(d.getDate() + dias)
  if (dias > 0) {
    while (d.getDay() === 0) {
      d.setDate(d.getDate() + 1)
    }
  }
  return d.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
}

export function getEndOfWeek(date: Date = new Date()): Date {
  const end = new Date(date)
  end.setDate(end.getDate() + (6 - end.getDay()))
  return end
}

/**
 * Devuelve el inicio del día en Bogotá hace `dias` días.
 * Útil para queries con límite temporal (ej: últimos 90 días).
 */
export function subDaysBogota(dias: number): Date {
  const hoy = getTodayString()
  const fecha = new Date(`${hoy}T00:00:00-05:00`)
  fecha.setDate(fecha.getDate() - dias)
  return fecha
}

export type DatePreset = 'ayer' | 'hoy' | 'manana' | 'semana' | 'todos' | 'turno'

export function getPresetDate(preset: DatePreset): { desde: string; hasta: string } | null {
  if (preset === 'todos') return null
  
  const hoy = new Date()
  const hoyStr = hoy.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
  
  switch (preset) {
    case 'ayer': {
      const ayer = new Date(hoy)
      ayer.setDate(ayer.getDate() - 1)
      const ayerStr = ayer.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
      return { desde: ayerStr, hasta: ayerStr }
    }
    case 'hoy':
      return { desde: hoyStr, hasta: hoyStr }
    case 'manana': {
      const manana = getNextBusinessDay(hoy)
      const mananaStr = manana.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
      return { desde: mananaStr, hasta: mananaStr }
    }
    case 'semana': {
      const finSemana = getEndOfWeek(hoy)
      const finSemanaStr = finSemana.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
      return { desde: hoyStr, hasta: finSemanaStr }
    }
    case 'turno': {
      const ayer = new Date(hoy)
      ayer.setDate(ayer.getDate() - 1)
      const ayerStr = ayer.toLocaleDateString('en-CA', { timeZone: TIMEZONE })
      return { desde: ayerStr, hasta: hoyStr }
    }
    default:
      return null
  }
}

export function formatDateLabel(dateStr: string): string {
  const date = new Date(dateStr + 'T00:00:00-05:00')
  return date.toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })
}

export function getDayLabel(date: Date): string {
  const days = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']
  return days[date.getDay()]
}
