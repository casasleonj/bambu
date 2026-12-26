// #1340: una comisión por reparto depende de la moto y el tipo de pago,
// no del rol de producción. ADMIN/CONTADOR se normalizan a FIJO y sin moto.
export const TIPOS_PAGO_COMISION_REPARTO = ['COMISION', 'MIXTO'] as const

export function comisionaReparto(usaMoto: boolean, tipoPago: string): boolean {
  return usaMoto && TIPOS_PAGO_COMISION_REPARTO.some((tipo) => tipo === tipoPago)
}
