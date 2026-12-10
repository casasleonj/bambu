// #755: medios permitidos en gastos operativos. BONO no es un desembolso.
export const MEDIOS_GASTO = ['EFECTIVO', 'NEQUI', 'DAVIPLATA', 'TRANSFERENCIA'] as const
export type MetodoPagoGasto = (typeof MEDIOS_GASTO)[number]
const etiquetas: Record<MetodoPagoGasto, string> = {
  EFECTIVO: 'Efectivo', NEQUI: 'Nequi', DAVIPLATA: 'Daviplata', TRANSFERENCIA: 'Transferencia',
}
export function etiquetaMetodoGasto(metodo?: string | null): string {
  return MEDIOS_GASTO.find(m => m === metodo) ? etiquetas[MEDIOS_GASTO.find(m => m === metodo)!] : 'Medio no registrado'
}
