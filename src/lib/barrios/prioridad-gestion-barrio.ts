/**
 * #859: prioridad de GESTIÓN DENTRO de cada barrio.
 * No decide el orden entre barrios (FIFO o Recorrido) ni modifica los pedidos.
 * Dentro de cada categoría conserva la antigüedad original.
 */
import { clasificarFranja } from '@/lib/pedidos-franja'
export interface PedidoGestionBarrio {
  estadoEntrega: string
  fechaEntrega?: Date | null
  saldo: number
  items: ReadonlyArray<{
    cantPedido: number
    cantEntrega: number
    cantRegaloPedido: number
    cantRegaloEntrega: number
  }>
}

/**
 * 0 = entrega exigible pendiente, incluido parcial
 * 1 = entrega pendiente programada para el futuro
 * 2 = entrega ya realizada, pero aún queda dinero por cobrar
 * 3 = entrega y cobro completados
 * 4 = anulado o cancelado (solo en consultas que los incluyen)
 */
export function nivelGestionBarrio(p: PedidoGestionBarrio, ahora: Date): number {
  if (p.estadoEntrega === 'ANULADO' || p.estadoEntrega === 'CANCELADO') return 4
  const faltanteFisico = p.estadoEntrega !== 'ENTREGADO' &&
    p.items.some(i => i.cantPedido > i.cantEntrega || i.cantRegaloPedido > i.cantRegaloEntrega)
  if (faltanteFisico) {
    if (p.fechaEntrega && p.fechaEntrega.getTime() > ahora.getTime()) return 1
    return 0
  }
  if (p.saldo > 0) return 2
  return 3
}

/**
 * #1238 (decisión del PO, 13-dic-2026): desempate dentro del mismo nivel del
 * barrio. 0 = pedido habitual (origen RECURRENTE) con entrega exigible ahora;
 * 1 = todo lo demás. No cambia el orden entre barrios ni los niveles de #859.
 */
export function prioridadHabitualBarrio(p: PedidoGestionBarrio & { origen?: string | null }, ahora: Date): number {
  return p.origen === 'RECURRENTE' && nivelGestionBarrio(p, ahora) === 0 ? 0 : 1
}

/**
 * #1238 (QA en navegador del 14-dic-2026; Ernei: «Sí, también por barrio»):
 * clave de orden dentro del barrio, igual que en la lista plana.
 * - `nivel`: el de #859, salvo que un pedido con entrega física pendiente y
 *   hora acordada que «ya toca» cuenta como exigible ahora (nivel 0), aunque su
 *   fecha guardada lleve una hora posterior a `ahora`.
 * - `prioridad`: 0 = «ya toca», 1 = habitual exigible, 2 = el resto.
 * Se ordena por `nivel`, luego `prioridad`, luego antigüedad. No cambia el orden
 * entre barrios ni los niveles de #859 para pedidos sin hora acordada.
 */
export function claveGestionBarrio(
  p: PedidoGestionBarrio & { origen?: string | null; entregaNoAntesDe?: string | null },
  ahora: Date,
): { nivel: number; prioridad: number } {
  const nivel = nivelGestionBarrio(p, ahora)
  const faltanteFisico = p.estadoEntrega !== 'ENTREGADO' &&
    p.estadoEntrega !== 'ANULADO' && p.estadoEntrega !== 'CANCELADO' &&
    p.items.some(i => i.cantPedido > i.cantEntrega || i.cantRegaloPedido > i.cantRegaloEntrega)
  if (faltanteFisico && clasificarFranja(p, ahora).franja === 'ya_toca') return { nivel: 0, prioridad: 0 }
  return { nivel, prioridad: prioridadHabitualBarrio(p, ahora) === 0 ? 1 : 2 }
}
