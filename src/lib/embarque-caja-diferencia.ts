import { Money } from '@/shared/domain/value-objects'

/** #1332: desde $1 real (100 centavos); independiente del umbral de sobrantes. */
export function montoCasoFaltanteCaja(diferencia: number, nota?: string): number {
  const faltante = -Money.fromDecimal(diferencia).cents
  return faltante >= 100 && !nota?.trim() ? faltante / 100 : 0
}

/** Resta cantidades monetarias ya cuantizadas, sin ruido del punto flotante. */
export function diferenciaCaja(entregado: number, esperado: number): number {
  return (Money.fromDecimal(entregado).cents - Money.fromDecimal(esperado).cents) / 100
}

/** Mantiene COP habitual para enteros y muestra centavos reales cuando existen. */
export function formatMontoConciliacion(monto: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency', currency: 'COP', minimumFractionDigits: Number.isInteger(monto) ? 0 : 2, maximumFractionDigits: 2,
  }).format(monto)
}
