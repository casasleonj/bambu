import type { Prisma } from '@prisma/client'

/** ADR-PAGO-EMBARQUE-CAPTURA-001: la misión es donde se recibió el dinero,
 * no donde está asignado hoy el pedido. Las anulaciones no aportan caja. */
export function filtroPagosCapturadosMision(embarqueId: string | { in: string[] }): Prisma.PagoWhereInput {
  return { embarqueId, pedido: { estadoEntrega: { notIn: ['ANULADO','CANCELADO'] } } }
}
