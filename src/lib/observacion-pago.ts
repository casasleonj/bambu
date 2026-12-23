// #1264: observación interna opcional de un pago (comisión o sueldo) o del cierre del día.
// Texto plano, hasta 500 caracteres, espacios en los extremos ignorados; vacío o solo espacios = sin nota.
// Se escribe una sola vez (al pagar / al cerrar) y no tiene endpoint de edición. Nunca sale en PDF, Reporte Jefes,
// mensajes al cliente, notificaciones, toasts, chips ni avisos; en Historial (auditoría) solo queda `observacionPresente`.

import { z } from 'zod'
import type { Prisma } from '@prisma/client'

export const OBSERVACION_MAX = 500

/** Recorta y convierte vacío/espacios en `null` (sin nota). No lanza: el tope lo valida el esquema. */
export function normalizarObservacion(valor: string | null | undefined): string | null {
  if (typeof valor !== 'string') return null
  const recortado = valor.trim()
  return recortado.length === 0 ? null : recortado
}

/**
 * Campo de entrada Zod: opcional. Recorta, vacío/espacios → `null` y exige ≤500 tras recortar.
 * Distingue «el cliente no mandó el campo» (`undefined`, p. ej. un reintento de un cliente anterior de comisión)
 * de «lo mandó vacío» (`null`). Donde no se necesita esa distinción, `normalizarObservacion` ya deja `null`.
 */
export const ObservacionOpcionalSchema = z
  .string()
  .optional()
  .transform((v) => (v === undefined ? undefined : normalizarObservacion(v)))
  .refine((v) => v === undefined || v === null || v.length <= OBSERVACION_MAX, {
    message: `La observación no puede superar ${OBSERVACION_MAX} caracteres`,
  })

/** #1264: nota interna, separada de las proyecciones del cierre y del PDF. */
export interface ObservacionPagoCierre {
  pagoId: string
  observacion: string
}

/** Solo los pagos canónicos ya atribuidos a esta fecha de caja, nunca por trabajador ni por concepto. */
export async function leerObservacionesComisionCaja(
  tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>,
  pagos: readonly { id: string }[],
): Promise<ObservacionPagoCierre[]> {
  const ids = [...new Set(pagos.map((p) => p.id))]
  if (!ids.length) return []
  const filas = await tx.pagoComisionRepartidor.findMany({
    where: { id: { in: ids }, observacion: { not: null } },
    select: { id: true, observacion: true },
  })
  return filas.flatMap((p) => p.observacion?.trim() ? [{ pagoId: p.id, observacion: p.observacion }] : [])
}

/** Roles que pueden leer observaciones y referencias de pago (mismo permiso que Cierre/Nómina). */
export const ROLES_LEEN_OBSERVACIONES = ['ADMIN', 'CONTADOR'] as const

export function puedeLeerObservaciones(role: string | null | undefined): boolean {
  return typeof role === 'string' && (ROLES_LEEN_OBSERVACIONES as readonly string[]).includes(role)
}

/** Copia el desglose de gastos sin la referencia `nominaId` (para roles sin permiso o para el snapshot `reporte`). */
export function gastosSinReferencia<T extends { nominaId?: string | null }>(gastos: readonly T[]): T[] {
  return gastos.map((g) => ({ ...g, nominaId: undefined }))
}

/** #1264: nota de una nómina pagada en efectivo dentro de caja, tal como la expone GET /api/cierre. */
export interface ObservacionNominaCaja {
  nominaId: string
  observacion: string
}

/**
 * #1264: reconstruye en la RESPUESTA la referencia `gasto → nómina` y la nota de esas nóminas para un cierre ya
 * cerrado. El snapshot `reporte` guarda `gastosDelDia` sin `nominaId` y no persiste la nota; esto es solo lectura,
 * no escribe el JSON ni las columnas, y solo incluye gastos de nómina con `nominaId` (la reversión de una nómina
 * anulada no lo lleva) que correspondan al mismo corte por id.
 */
export async function leerObservacionesNominaCaja(
  tx: Pick<Prisma.TransactionClient, 'gasto' | 'nomina'>,
  gastos: readonly { id: string }[],
): Promise<{ observaciones: ObservacionNominaCaja[]; porGasto: Record<string, string> }> {
  const ids = [...new Set(gastos.map((g) => g.id))]
  if (!ids.length) return { observaciones: [], porGasto: {} }
  const referencias = await tx.gasto.findMany({
    where: { id: { in: ids }, nominaId: { not: null } },
    select: { id: true, nominaId: true },
  })
  const nominasIds = [...new Set(referencias.map((r) => r.nominaId).filter((v): v is string => !!v))]
  if (!nominasIds.length) return { observaciones: [], porGasto: {} }
  const nominas = await tx.nomina.findMany({
    where: { id: { in: nominasIds }, observacion: { not: null } },
    select: { id: true, observacion: true },
  })
  // #1264: el contrato canoniza con `trim` (vacío o solo espacios = sin nota); una fila heredada con espacios
  // no debe mostrar un recuadro vacío. Se compara normalizado y se devuelve el valor tal como está guardado.
  const observaciones = nominas.filter((n) => normalizarObservacion(n.observacion) !== null)
    .map((n) => ({ nominaId: n.id, observacion: n.observacion ?? '' }))
  const conNota = new Set(observaciones.map((o) => o.nominaId))
  const porGasto: Record<string, string> = {}
  for (const r of referencias) {
    if (r.nominaId && conNota.has(r.nominaId)) porGasto[r.id] = r.nominaId
  }
  return { observaciones, porGasto }
}

/** #1264: gastos del snapshot guardado (`reporte`) si los trae como lista; `null` si el cierre no la guardó.
 *  Conserva TODAS las filas tal cual (incluidas las heredadas sin `id`): la referencia solo se usa para lookup en
 *  la copia de respuesta, nunca para filtrar ni borrar filas. */
export function gastosDeReporte(valor: unknown): unknown[] | null {
  if (!valor || typeof valor !== 'object') return null
  const gastos = (valor as Record<string, unknown>).gastosDelDia
  return Array.isArray(gastos) ? gastos : null
}

/** #1264: ids consultables (string) de las filas del snapshot; las heredadas sin `id` quedan fuera del lookup. */
export function idsGastosReporte(gastos: readonly unknown[]): { id: string }[] {
  return gastos.flatMap((g) => (g && typeof g === 'object' && typeof (g as { id?: unknown }).id === 'string'
    ? [{ id: (g as { id: string }).id }] : []))
}

/** #1264: copia las filas con la referencia `nominaId` reconstruida solo en la respuesta (nunca en el snapshot).
 *  Las filas sin `id` o sin nota se devuelven intactas: no se pierde ninguna fila de la lista original. */
export function gastosConReferencia(gastos: readonly unknown[], porGasto: Readonly<Record<string, string>>): unknown[] {
  return gastos.map((g) => {
    if (!g || typeof g !== 'object') return g
    const id = (g as { id?: unknown }).id
    return typeof id === 'string' && porGasto[id] ? { ...g, nominaId: porGasto[id] } : g
  })
}
