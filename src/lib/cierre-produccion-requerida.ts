// #1029 HU-03 — regla del PO (2026-12-11): sin producción reportada y sin marcar «Ese día no se produjo», el día no se
// cierra. La misma regla decide el botón de la pantalla y la validación del servidor.
import type { Prisma } from '@prisma/client'
import { motivoFechaProduccionInvalida } from '@/lib/produccion-fecha'
import { startOfDayInBogota } from '@/lib/date-helpers'

export class ProduccionFaltanteError extends Error {
  constructor(readonly fecha: string) {
    super('PRODUCCION_FALTANTE')
  }
}

interface Entrada {
  fecha: string
  /** Día comercial actual en Bogotá (YYYY-MM-DD). */
  hoy: string
  hayProduccion: boolean
  /** `undefined`: cliente anterior que no declara la marca; conserva el comportamiento previo (como #740). */
  sinProduccion: boolean | undefined
}

/**
 * ¿Hay que reportar la producción (o marcar que no se produjo) antes de cerrar?
 * Solo exige donde existe salida: un día fuera de la ventana de producción atrasada no deja registrar producción ni
 * marcar la casilla; exigirla allí bloquearía ese día y, por #306, todos los posteriores.
 */
export function exigeProduccionAlCerrar({ fecha, hoy, hayProduccion, sinProduccion }: Entrada): boolean {
  if (hayProduccion || sinProduccion !== false) return false
  return motivoFechaProduccionInvalida(fecha, hoy) === null
}

/** Servidor: cuenta las producciones del día dentro de la transacción del cierre. */
export async function exigirProduccionReportada(
  tx: Prisma.TransactionClient,
  { fecha, hoy, sinProduccion }: Omit<Entrada, 'hayProduccion'>,
): Promise<void> {
  if (!exigeProduccionAlCerrar({ fecha, hoy, hayProduccion: false, sinProduccion })) return
  const gte = startOfDayInBogota(fecha)
  const lt = new Date(gte.getTime() + 86_400_000)
  const producciones = await tx.produccion.count({ where: { fecha: { gte, lt } } })
  if (producciones === 0) throw new ProduccionFaltanteError(fecha)
}
