import type { RepartoFiadosPreviewDTO } from '@/modules/pedidos/application/dto'

/**
 * #1243 (QA del PR #1244): cifras del pedido NUEVO que muestra el formulario cuando el pago abona primero fiados
 * anteriores. «Pagado», «Saldo», el verbo del botón y «anticipado (pagado)» hablan del pedido nuevo: el dinero que
 * fue a otros pedidos no lo pagó. Sin reparto, todo queda como lo calcula el servidor (`calculation`).
 * `calculation` sigue siendo la fuente de la promesa de pago y del límite de fiados (decisión aprobada en la maqueta).
 */
export function cifrasPedidoNuevo(
  calc: { totalPagado: number; saldoProyectado: number } | null | undefined,
  reparto: RepartoFiadosPreviewDTO | null | undefined,
): { totalPagado: number | undefined; saldoPendiente: number | undefined; quedaPagado: boolean } {
  if (reparto) return { totalPagado: reparto.alPedido, saldoPendiente: reparto.saldoPedido, quedaPagado: reparto.saldoPedido <= 0 }
  return { totalPagado: calc?.totalPagado, saldoPendiente: calc?.saldoProyectado, quedaPagado: (calc?.saldoProyectado ?? 1) <= 0 }
}

export interface RepartoVisto { clienteId: string; deudaAntes: number; version: string }

/**
 * #1243: ¿otro usuario cobró a este cliente mientras se armaba el pedido? Entre dos vistas previas del MISMO cliente,
 * la deuda bajó (otra versión). Cambiar de cliente no es conflicto. Si el reparto desaparece no se avisa: la vista
 * previa también lo omite cuando no pudo leer los fiados, y un aviso falso de «otro usuario cobró» confunde más que
 * ayuda; el aviso final dice lo que hizo el servidor.
 */
export function conflictoEntreRepartos(
  previo: RepartoVisto | null,
  actual: RepartoFiadosPreviewDTO | null | undefined,
  ctx: { clienteId: string },
): boolean {
  if (!previo || previo.clienteId !== ctx.clienteId || !actual) return false
  return actual.version !== previo.version && actual.deudaAntes < previo.deudaAntes
}
