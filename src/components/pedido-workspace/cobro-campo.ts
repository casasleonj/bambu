import type { DraftPago } from './types'

type Metodo = DraftPago['metodo']

/**
 * Regla del campo único «Recibido» de la tarjeta Cobro (#1083).
 *
 * El campo nace con el total completo al elegir el método. Lo que la persona
 * escribe define lo que se registra:
 *  - recibido ≥ total → se registra el TOTAL (pago completo, sigue al total).
 *    En efectivo el excedente es solo cambio: no se guarda ni se vuelve saldo
 *    a favor. En los demás métodos (dinero electrónico) no hay cambio: el valor
 *    se limita al total (`tope`).
 *  - recibido < total → se registra lo recibido como pago parcial; el resto
 *    queda como saldo del cliente.
 *
 * Comparaciones en centavos para no depender de la coma flotante.
 */
const centavos = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * 100)

export interface ResultadoCampoCobro {
  /** COMPLETO: el pago sigue al total (PAGAR_COMPLETO). PARCIAL: monto fijo (SET_PAGOS). */
  accion: 'COMPLETO' | 'PARCIAL'
  /** Pagos aplicados para `accion === 'PARCIAL'`. En COMPLETO los calcula el reductor. */
  pagos: DraftPago[]
  /** Texto a conservar en «Recibido» (solo efectivo con excedente); '' si no aplica. */
  recibido: string
  /** El valor superaba el total en un método sin cambio y se limitó al total. */
  tope: boolean
}

/** `valor` es el texto del campo; vacío o no numérico cuenta como 0. */
export function resolverCampoCobro(metodo: Metodo, total: number, valor: string): ResultadoCampoCobro {
  const n = Math.max(0, Number(valor) || 0)
  const cubreTotal = centavos(n) >= centavos(total)
  if (cubreTotal) {
    const excedente = centavos(n) > centavos(total)
    const esEfectivo = metodo === 'EFECTIVO'
    return {
      accion: 'COMPLETO',
      pagos: [],
      recibido: esEfectivo && excedente ? valor : '',
      tope: !esEfectivo && excedente,
    }
  }
  return { accion: 'PARCIAL', pagos: [{ metodo, monto: n }], recibido: '', tope: false }
}
