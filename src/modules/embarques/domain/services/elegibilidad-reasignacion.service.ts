/** #452: filtro puro de elegibilidad. No ejecuta reasignaciones ni modifica
 * cantidades, compromisos, pedidos o pagos. La protección nunca se infiere
 * de bloqueado comercial. Un destino protegido es inelegible. */
import type { StockSnapshot } from '@/lib/embarque-capacidad'
import { PRODUCTOS_DISPONIBILIDAD } from './disponibilidad-fisica.service'

export interface CandidatoEscasez {
  id: string
  clienteId: string
  negocioId: string | null
  embarqueId: string | null
  protegidoTitular: boolean
  protegidoNegocio: boolean
  tienePagoOAnticipo: boolean
  tieneEntrega: boolean
  estado: string
  pendiente: StockSnapshot
  /** Orden de visita ya determinado por el sistema. null = no hay orden verificable. */
  ordenVisita: number | null
}

export function elegiblesEscasez(input: {
  embarqueId: string
  pedidoOrigenId: string
  clienteOrigenId: string
  deficit: StockSnapshot
  candidatos: readonly CandidatoEscasez[]
}): CandidatoEscasez[] {
  if (!PRODUCTOS_DISPONIBILIDAD.some(p => input.deficit[p] > 0) ||
      PRODUCTOS_DISPONIBILIDAD.some(p => !Number.isSafeInteger(input.deficit[p]) || input.deficit[p] < 0)) return []
  return input.candidatos.filter(c =>
    c.id !== input.pedidoOrigenId && c.clienteId !== input.clienteOrigenId &&
    c.embarqueId === input.embarqueId && c.estado === 'EN_RUTA' &&
    !c.protegidoTitular && !c.protegidoNegocio && !c.tienePagoOAnticipo && !c.tieneEntrega &&
    PRODUCTOS_DISPONIBILIDAD.every(p => Number.isSafeInteger(c.pendiente[p]) && c.pendiente[p] >= input.deficit[p]),
  )
}

/** Sugiere únicamente cuando hay un candidato o el orden de ruta vigente da
 * una prioridad inequívoca a uno. No inventa pesos, urgencias ni horarios.
 * Si hubo afectado previo, solo su reconsideración es una sugerencia automática:
 * qué hacer si no cubre se deja al contrato de negocio, aún no resuelto. */
export function sugerirCandidatoEscasez(elegibles: readonly CandidatoEscasez[], afectadoAnterior?: { clienteId: string; negocioId: string | null }): CandidatoEscasez | null {
  if (afectadoAnterior) {
    const anteriores = elegibles.filter(c => c.clienteId === afectadoAnterior.clienteId && c.negocioId === afectadoAnterior.negocioId)
    return sugerirCandidatoEscasez(anteriores)
  }
  if (elegibles.length === 1) return elegibles[0]
  if (!elegibles.length || elegibles.some(c => c.ordenVisita === null || !Number.isSafeInteger(c.ordenVisita))) return null
  const masLejano = Math.max(...elegibles.map(c => c.ordenVisita!))
  const candidatos = elegibles.filter(c => c.ordenVisita === masLejano)
  return candidatos.length === 1 ? candidatos[0] : null
}
