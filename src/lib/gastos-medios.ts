// #755: medios permitidos en gastos operativos. BONO no es un desembolso.
export const MEDIOS_GASTO = ['EFECTIVO', 'NEQUI', 'DAVIPLATA', 'TRANSFERENCIA', 'FUERA_DE_CAJA'] as const
export type MetodoPagoGasto = (typeof MEDIOS_GASTO)[number]
const etiquetas: Record<MetodoPagoGasto, string> = {
  EFECTIVO: 'Efectivo', NEQUI: 'Nequi', DAVIPLATA: 'Daviplata', TRANSFERENCIA: 'Transferencia', FUERA_DE_CAJA: 'Fuera de caja',
}
export function etiquetaMetodoGasto(metodo?: string | null): string {
  const conocido = MEDIOS_GASTO.find(m => m === metodo)
  return conocido ? etiquetas[conocido] : 'Medio no registrado'
}

// El DTO distingue pago exterior de un medio histórico desconocido.
// Nunca agregar FUERA_DE_CAJA al enum de pagos de pedidos/embarques.
export function persistirMedioGasto(metodo: MetodoPagoGasto | null) {
  return { metodoPago: metodo === 'FUERA_DE_CAJA' ? null : metodo, fueraDeCaja: metodo === 'FUERA_DE_CAJA' }
}
export function medioGastoDeclarado<T extends string | null | undefined>(metodo: T, fueraDeCaja?: boolean): T | 'FUERA_DE_CAJA' {
  return fueraDeCaja ? 'FUERA_DE_CAJA' : metodo
}
export function gastoParaDTO<T extends { metodoPago?: string | null; fueraDeCaja?: boolean }>(gasto: T) {
  return { ...gasto, metodoPago: medioGastoDeclarado(gasto.metodoPago, gasto.fueraDeCaja) }
}
// Los registros preexistentes mantienen su huella exacta: falso equivale a ausencia de la columna.
export function clavesHuellaGasto<T extends { fueraDeCaja?: boolean }>(gasto: T) {
  return Object.keys(gasto).filter(k => k !== 'fueraDeCaja' || gasto.fueraDeCaja).sort()
}
export function gastoRestaCaja(medio?: string | null, fueraDeCaja?: boolean) {
  return !['NEQUI', 'DAVIPLATA', 'TRANSFERENCIA', 'FUERA_DE_CAJA'].includes(medioGastoDeclarado(medio, fueraDeCaja) ?? '')
}

// No atribuir un medio a movimientos históricos. La cifra provisional conserva
// la resta histórica de movimientos sin clasificación; no acredita su medio.
export function resumirGastosPorMedio(gastos: readonly { monto: unknown; metodoPago?: string | null; fueraDeCaja?: boolean; origen?: string }[]) {
  let efectivo = 0, digital = 0, fueraDeCaja = 0, sinMedio = 0, sinMedioOperativos = 0
  for (const gasto of gastos) {
    const monto = Math.round(Number(gasto.monto) * 100)
    const medio = medioGastoDeclarado(gasto.metodoPago, gasto.fueraDeCaja)
    if (medio === 'EFECTIVO') efectivo += monto
    else if (medio === 'FUERA_DE_CAJA') fueraDeCaja += monto
    else if (medio === 'NEQUI' || medio === 'DAVIPLATA' || medio === 'TRANSFERENCIA') digital += monto
    else {
      sinMedio += monto
      if (gasto.origen === 'GASTOS' && monto !== 0) sinMedioOperativos++
    }
  }
  return {
    totalGastos: (efectivo + digital + fueraDeCaja + sinMedio) / 100,
    gastosEfectivo: efectivo / 100,
    gastosDigitales: digital / 100,
    gastosFueraDeCaja: fueraDeCaja / 100,
    gastosSinMedio: sinMedio / 100,
    gastosCajaCalculados: (efectivo + sinMedio) / 100,
    gastosSinMedioOperativos: sinMedioOperativos,
  }
}
