/**
 * #1052: una visita de Recorrido/Cercanía solo existe si queda una
 * ENTREGA a domicilio o un COBRO por mercancía ya entregada.
 * No es un filtro financiero: General conserva todos los registros.
 */
import { esVentaAnonima } from "@/lib/barrios/grupo-barrio";

export interface OperacionParaGestionPendiente {
  clienteId?: string | null;
  origen?: string | null;
  canal?: string | null;
  estado?: string | null;
  estadoEntrega?: string | null;
  estadoPago?: string | null;
  saldo?: number | null;
}

export function esGestionPendientePedido(p: OperacionParaGestionPendiente): boolean {
  if (p.canal !== "DOMICILIO" || p.origen === "VENTA_LIBRE" || esVentaAnonima(p) ||
      p.estado === "ANULADO" || p.estado === "CANCELADO" ||
      p.estadoEntrega === "ANULADO" || p.estadoEntrega === "CANCELADO" ||
      p.estadoPago === "ANULADO") return false;

  // Un ENTREGADO no necesita segunda entrega: solo regresar por la deuda.
  if (p.estadoEntrega === "ENTREGADO")
    return typeof p.saldo === "number" && Number.isFinite(p.saldo) && p.saldo > 0;

  return true;
}
