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
