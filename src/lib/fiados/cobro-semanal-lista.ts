/** #1060 D10 fase 4: arma la lista «Cobro semanal» (solo lectura) a partir de las tareas abiertas. */
import { diasDesdeVencimiento } from './cobro-semanal-d10'

export interface TareaCobroItem {
  pedidoId: string
  numero: number
  cliente: string
  saldo: number
  vencimiento: string
  dias: number
  escalada: boolean
  dueno: string | null
  avisadaAt: string | null
  escaladaAt: string | null
}

export interface TareaCobroFila {
  estado: string
  vencimientoRef: Date
  avisadaAt: Date | null
  escaladaAt: Date | null
  dueno: { nombre: string; apellido?: string | null } | null
  pedido: { id: string; numero: number; cliente: { nombre: string; apellido: string | null } }
}

const nombre = (p: { nombre: string; apellido?: string | null }) => [p.nombre, p.apellido].filter(Boolean).join(' ')

/** Omite las tareas sin saldo exigible (ya cobradas) y ordena: escaladas y más viejas primero. */
export function armarCobroSemanal(filas: TareaCobroFila[], exigibles: Map<string, number>, ahora: Date): TareaCobroItem[] {
  return filas
    .filter(f => (exigibles.get(f.pedido.id) ?? 0) > 0)
    .map((f): TareaCobroItem => ({
      pedidoId: f.pedido.id,
      numero: f.pedido.numero,
      cliente: nombre(f.pedido.cliente),
      saldo: exigibles.get(f.pedido.id) ?? 0,
      vencimiento: f.vencimientoRef.toISOString(),
      dias: diasDesdeVencimiento(f.vencimientoRef, ahora),
      escalada: f.estado === 'ESCALADA',
      dueno: f.dueno ? nombre(f.dueno) : null,
      avisadaAt: f.avisadaAt?.toISOString() ?? null,
      escaladaAt: f.escaladaAt?.toISOString() ?? null,
    }))
    .sort((a, b) => b.dias - a.dias)
}
