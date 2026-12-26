/**
 * #561 — Origen propio del excedente de pago al CREAR un pedido.
 *
 * Decisión de Brain (aprobada en el hilo de #561): no es `PAGAR_FIADO` (sobrante de
 * «Cobrar fiado»); es su propio origen, literal en `IngresoSaldoFavor.origen` y
 * etiqueta en el historial del cliente (#696).
 */
export const ORIGEN_EXCEDENTE_PAGO_PEDIDO = 'Excedente de pago de pedido' as const
