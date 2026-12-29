import type { Pedido } from '../../domain/entities/Pedido'

export const PEDIDO_ORIGEN_IDENTIDAD_INVALIDA = 'PEDIDO_ORIGEN_IDENTIDAD_INVALIDA'

/** G11.B: un pedido nuevo vinculado mantiene el comprador y el canal del origen.
 * Un negocio y la persona titular no son destinos intercambiables.
 */
export function validarIdentidadNuevaDemanda(
  origen: Pick<Pedido, 'clienteId' | 'negocioId' | 'canal'>,
  input: { clienteId?: string | null; negocioId?: string | null; canal: string; clienteNuevo?: unknown },
): void {
  if (input.clienteNuevo || origen.clienteId !== input.clienteId
    || (origen.negocioId ?? null) !== (input.negocioId ?? null)
    || origen.canal.get() !== input.canal) {
    throw new Error(PEDIDO_ORIGEN_IDENTIDAD_INVALIDA)
  }
}
