import type { EntregaConsulta } from './entregas-consulta'

/** #1375: un hecho canónico completo, registrado y ocurrido antes de CREAR
 * esta misión, no puede ser una salida de ella. Esto excluye solo la misión
 * consultada; no demuestra el origen físico (ni lo convierte en null). Un
 * día impreciso debe terminar antes del nacimiento de la misión. Un origen
 * explícito o contradictorio nunca se corrige por inferencia temporal. */
export function entregaAnteriorAMision(h: EntregaConsulta, creadaAt: Date | undefined): boolean {
  if (!creadaAt || !h.registradoAt || h.fuente !== 'AUDITORIA' || h.incompleto || !h.cantidades?.length ||
      h.embarqueSalidaId !== undefined || h.embarqueId !== undefined || !Number.isFinite(+h.fecha) ||
      !Number.isFinite(+h.registradoAt) || !Number.isFinite(+creadaAt) || +h.registradoAt >= +creadaAt) return false
  if (!h.cantidades.every(l=>Number.isSafeInteger(l.cantidad) && l.cantidad >= 0)) return false
  if (h.precisionDia === true) {
    const inicio = new Date(`${h.fecha.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })}T00:00:00-05:00`)
    return +h.registradoAt >= +inicio && +inicio + 86400000 <= +creadaAt
  }
  return h.precisionDia === false && +h.fecha <= +h.registradoAt && +h.fecha < +creadaAt
}

