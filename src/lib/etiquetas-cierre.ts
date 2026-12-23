/**
 * #1029 HU-04 (#632): nombres en palabras para valores internos que el cierre mostraba tal cual
 * (VENTA_RAPIDA, EN_RUTA…). Un valor desconocido no se muestra crudo.
 */
const ORIGEN: Record<string, string> = {
  PEDIDO: 'Pedido',
  VENTA_RAPIDA: 'Venta en el punto',
  VENTA_LIBRE: 'Venta libre',
  RECURRENTE: 'Pedido habitual',
}

const ESTADO_EMBARQUE: Record<string, string> = {
  ABIERTO: 'Abierto',
  EN_RUTA: 'En ruta',
  CERRADO: 'Cerrado',
  CANCELADO: 'Cancelado',
}

export function etiquetaOrigen(origen: string): string {
  return ORIGEN[origen] ?? 'Otro'
}

export function etiquetaEstadoEmbarque(estado: string): string {
  return ESTADO_EMBARQUE[estado] ?? 'Otro'
}
