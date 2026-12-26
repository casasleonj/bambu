import type { Prisma } from '@prisma/client'

/** El error de la guarda SQL se reconoce sin depender de la variante Prisma. */
export const CONCILIACION_865_PROTEGIDA = 'CONCILIACION_865_PROTEGIDA'
export const MENSAJE_CONCILIACION_865_PROTEGIDA =
  'Este recibo o pedido ya tiene una conciliación histórica. Para corregirlo, revisa primero el caso de conciliación; no se registró ningún cambio.'

export function esConciliacion865Protegida(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const mensaje = (error as { message?: unknown }).message
  return typeof mensaje === 'string' && mensaje.includes(CONCILIACION_865_PROTEGIDA)
}


/** Incluye ambas puntas del acto; un hijo conciliado también impide anular su padre. */
export async function pedidosConConciliacion865(
  tx: Pick<Prisma.TransactionClient, 'fiadoConciliacion'>, pedidoIds: string[],
): Promise<boolean> {
  if (pedidoIds.length === 0) return false
  return !!await tx.fiadoConciliacion.findFirst({
    where: { OR: [
      { facturaOrigen: { pedidoId: { in: pedidoIds } } },
      { facturaDestino: { pedidoId: { in: pedidoIds } } },
    ] }, select: { id: true },
  })
}
