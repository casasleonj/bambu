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

// #1207 — decisión del PO (2026-12-12): si el día tiene producción y la última no trae conteo final de agua o de hielo
// («Aún no se cuenta»), el día no se cierra. El conteo oficial se completa en Producción; el cierre nunca guarda 0 en su
// lugar, porque ese 0 pasaría al stock inicial del día siguiente.

export type ProductoConteoFinal = 'PACA_AGUA' | 'PACA_HIELO'

export class ConteoFinalFaltanteError extends Error {
  constructor(readonly fecha: string, readonly productos: ProductoConteoFinal[]) {
    super('CONTEO_FINAL_FALTANTE')
  }
}

interface ItemConteo {
  producto: string
  stockFinFisico: number | null
}

/** Productos sin conteo final en la última producción del día. Un producto sin fila cuenta como sin conteo. */
export function productosSinConteoFinal(items: readonly ItemConteo[]): ProductoConteoFinal[] {
  const productos: ProductoConteoFinal[] = ['PACA_AGUA', 'PACA_HIELO']
  return productos.filter((p) => items.find((i) => i.producto === p)?.stockFinFisico == null)
}

/**
 * ¿Falta el conteo final antes de cerrar? Solo dentro de la ventana de producción atrasada, igual que
 * `exigeProduccionAlCerrar`: fuera de ella la producción no se puede corregir y exigirlo bloquearía ese día y,
 * por #306, todos los posteriores.
 */
export function exigeConteoFinalAlCerrar({ fecha, hoy, hayProduccion, faltaConteoFinal }: {
  fecha: string
  hoy: string
  hayProduccion: boolean
  faltaConteoFinal: boolean
}): boolean {
  if (!hayProduccion || !faltaConteoFinal) return false
  return motivoFechaProduccionInvalida(fecha, hoy) === null
}

/** Servidor: lee la última producción del día dentro de la transacción del cierre (mismo orden que el resumen). */
export async function exigirConteoFinalReportado(
  tx: Prisma.TransactionClient,
  { fecha, hoy }: { fecha: string; hoy: string },
): Promise<void> {
  if (motivoFechaProduccionInvalida(fecha, hoy) !== null) return
  const gte = startOfDayInBogota(fecha)
  const lt = new Date(gte.getTime() + 86_400_000)
  const ultima = await tx.produccion.findFirst({
    where: { fecha: { gte, lt } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { items: { select: { producto: true, stockFinFisico: true } } },
  })
  if (!ultima) return
  const faltan = productosSinConteoFinal(ultima.items)
  if (faltan.length > 0) throw new ConteoFinalFaltanteError(fecha, faltan)
}
