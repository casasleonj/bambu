/** #865 F3b: reglas puras del diálogo «Trasladar a trabajador» (sin React, probables aisladas). */

export type CodigoTraslado =
  | 'SOLICITUD_INVALIDA' | 'SIN_PERMISO' | 'REFERENCIA_DISTINTA' | 'SALDO_CAMBIO'
  | 'RESPONSABLE_NO_VALIDO' | 'TRASLADO_NO_ACTIVADO'

export type ResultadoTraslado =
  | { tipo: 'ok'; monto: number }
  | { tipo: 'saldo-cambio' }
  | { tipo: 'no-activado' }
  | { tipo: 'rechazo'; mensaje: string }
  | { tipo: 'reintentable'; mensaje: string }

/** Centavos de un importe en pesos; evita errores de coma flotante al comparar. */
export const aCentavos = (pesos: number): number => Math.round(pesos * 100)

/** Interpreta lo que escribe la persona: «$ 12.500», «12500» o «12.500,50». Devuelve centavos o null. */
export function centavosEscritos(texto: string): number | null {
  const limpio = texto.replace(/[$\s]/g, '').replace(/\./g, '').replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(limpio)) return null
  return aCentavos(Number(limpio))
}

/** La confirmación exige escribir el importe exacto que se traslada. */
export const importeConfirmado = (texto: string, montoPesos: number): boolean =>
  centavosEscritos(texto) === aCentavos(montoPesos)

export const motivoValido = (motivo: string): boolean => motivo.trim().length > 0

export function clasificarRespuesta(status: number, code: string | undefined, monto: number | undefined, mensaje: string): ResultadoTraslado {
  if (status === 200 || status === 201) return { tipo: 'ok', monto: monto ?? 0 }
  if (code === 'SALDO_CAMBIO') return { tipo: 'saldo-cambio' }
  if (code === 'TRASLADO_NO_ACTIVADO') return { tipo: 'no-activado' }
  if (status >= 500 || !code) return { tipo: 'reintentable', mensaje: 'No se pudo trasladar. Nada cambió; puedes reintentar.' }
  return { tipo: 'rechazo', mensaje }
}
