/**
 * #865 F2d: reconoce el error que lanza la guarda de la base (`trg_pedido_trasladado_inmutable_865`)
 * cuando algo intenta cambiar el dinero o anular un pedido que ya se trasladó a un trabajador.
 * Por el ORM llega como `PrismaClientUnknownRequestError` y por SQL crudo como código P2010; en ambos casos el
 * texto `PEDIDO_TRASLADADO` viaja en el mensaje, así que se reconoce por duck-typing (no por `instanceof`).
 */
export const PEDIDO_TRASLADADO = 'PEDIDO_TRASLADADO'

export const MENSAJE_PEDIDO_TRASLADADO =
  'Este pedido ya se trasladó a un trabajador: su deuda dejó de ser del cliente y no admite pagos, correcciones ni anulación. Consulta el caso de responsabilidad.'

export function esPedidoTrasladado(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const mensaje = (error as { message?: unknown }).message
  return typeof mensaje === 'string' && mensaje.includes(PEDIDO_TRASLADADO)
}
