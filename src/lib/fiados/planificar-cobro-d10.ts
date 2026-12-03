/**
 * #1060 · D10 fase 3: decide qué hace el cron con cada promesa vencida. Solo decide; no escribe.
 * Acciones: crear la tarea de cobro (día 7) o escalar a los dueños (día 14). Nunca cobra ni traslada.
 * Es idempotente: si la tarea ya existe, no se crea otra; si ya se escaló, no se vuelve a escalar.
 */
import { faseCobro } from './cobro-semanal-d10'

export interface PromesaVencida {
  pedidoId: string
  vencimiento: Date
  saldoExigible: number
}

export interface TareaExistente {
  pedidoId: string
  estado: 'ABIERTA' | 'ESCALADA' | 'CERRADA'
}

export type AccionCobro =
  | { tipo: 'CREAR_TAREA'; pedidoId: string; vencimientoRef: Date }
  | { tipo: 'ESCALAR'; pedidoId: string }

export function planificarCobroFiados(
  promesas: PromesaVencida[],
  tareas: TareaExistente[],
  ahora: Date,
): AccionCobro[] {
  const porPedido = new Map(tareas.map((t) => [t.pedidoId, t]))
  const acciones: AccionCobro[] = []
  for (const p of promesas) {
    if (p.saldoExigible <= 0) continue
    const fase = faseCobro(p.vencimiento, ahora)
    const tarea = porPedido.get(p.pedidoId)
    if (fase === 'TAREA_COBRO' && !tarea) {
      acciones.push({ tipo: 'CREAR_TAREA', pedidoId: p.pedidoId, vencimientoRef: p.vencimiento })
    } else if (fase === 'ESCALAR_DUENOS' && tarea?.estado !== 'ESCALADA' && tarea?.estado !== 'CERRADA') {
      acciones.push({ tipo: 'ESCALAR', pedidoId: p.pedidoId })
    }
  }
  return acciones
}
