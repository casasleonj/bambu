import { esCreditoAplicado } from '@/lib/cobro-naturaleza'
import type { CerrarEmbarqueInput } from '../../application/dto'

/**
 * #1348: cerrar un embarque captura exclusivamente dinero recibido en la misión.
 * BONO representa un crédito ya recibido, que solo se consume en los escritores
 * canónicos de Cartera/Pedidos. No presumimos un débito ni lo ejecutamos aquí.
 * Esta validación mira las anotaciones nuevas, nunca Pagos históricos del pedido.
 */
export function validarPagosNuevosCierre(input: Pick<CerrarEmbarqueInput, 'pedidos' | 'ventasLibres'>): void {
  const hayCredito = (pagos: readonly { metodo: string; monto: number }[]) =>
    pagos.some(pago => pago.monto > 0 && esCreditoAplicado(pago.metodo))

  if (input.pedidos.some(pedido => hayCredito(pedido.pagos))) {
    throw new Error('BONO_NO_ADMITIDO_CIERRE: El saldo a favor no es dinero nuevo del embarque. Quita el BONO anotado y aplica el crédito por la vía autorizada de Pedidos/Cartera antes de conciliar.')
  }
  for (const venta of input.ventasLibres ?? []) {
    if (!hayCredito(venta.pagos)) continue
    // Preservar el contrato de error del adicional C2 ya validado (#1332).
    if (venta.pedidoOrigenId) throw new Error('ADICIONAL_PAGO_INVALIDO: El saldo a favor no se puede aplicar desde este cierre.')
    throw new Error('BONO_NO_ADMITIDO_CIERRE: No se aplica saldo a favor en una venta libre del cierre. Quita el BONO; el crédito se gestiona por la vía autorizada de Pedidos/Cartera.')
  }
}
