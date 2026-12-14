// #755: medios permitidos en gastos operativos. BONO no es un desembolso.
export const MEDIOS_GASTO = ['EFECTIVO', 'NEQUI', 'DAVIPLATA', 'TRANSFERENCIA'] as const
export type MetodoPagoGasto = (typeof MEDIOS_GASTO)[number]
const etiquetas: Record<MetodoPagoGasto, string> = {
  EFECTIVO: 'Efectivo', NEQUI: 'Nequi', DAVIPLATA: 'Daviplata', TRANSFERENCIA: 'Transferencia',
}
export function etiquetaMetodoGasto(metodo?: string | null): string {
  const conocido = MEDIOS_GASTO.find(m => m === metodo)
  return conocido ? etiquetas[conocido] : 'Medio no registrado'
}

// No atribuir un medio a movimientos históricos. La cifra provisional conserva
// la resta histórica de movimientos sin clasificación; no acredita su medio.
export function resumirGastosPorMedio(gastos: readonly { monto: unknown; metodoPago?: string | null; origen?: string }[]) {
  let efectivo = 0, digital = 0, sinMedio = 0, sinMedioOperativos = 0
  for (const gasto of gastos) {
    const monto = Math.round(Number(gasto.monto) * 100)
    if (gasto.metodoPago === 'EFECTIVO') efectivo += monto
    else if (gasto.metodoPago === 'NEQUI' || gasto.metodoPago === 'DAVIPLATA' || gasto.metodoPago === 'TRANSFERENCIA') digital += monto
    else {
      sinMedio += monto
      if (gasto.origen === 'GASTOS' && monto !== 0) sinMedioOperativos++
    }
  }
  return {
    totalGastos: (efectivo + digital + sinMedio) / 100,
    gastosEfectivo: efectivo / 100,
    gastosDigitales: digital / 100,
    gastosSinMedio: sinMedio / 100,
    gastosCajaCalculados: (efectivo + sinMedio) / 100,
    gastosSinMedioOperativos: sinMedioOperativos,
  }
}
