import type { Prisma } from '@prisma/client'

/** #474: habilitación física, no cargo laboral, login, rol de acceso ni nómina.
 * Capacidad entera positiva y máximo del contrato de TrabajadorCreateSchema. */
export const MAX_CAPACIDAD_MOTO_KG = 5000
export const WHERE_TRABAJADOR_REPARTO = { activo: true, usaMoto: true, capacidadKg: { gte: 1, lte: MAX_CAPACIDAD_MOTO_KG } } satisfies Prisma.TrabajadorWhereInput

export interface TrabajadorReparto {
  activo: boolean
  usaMoto: boolean
  capacidadKg: number
}

export type MotivoNoAptoReparto = 'TRABAJADOR_INACTIVO' | 'TRABAJADOR_SIN_MOTO' | 'TRABAJADOR_CAPACIDAD_INVALIDA'
const mensajes: Record<MotivoNoAptoReparto, string> = {
  TRABAJADOR_INACTIVO: 'Este trabajador está inactivo. Revisa su configuración antes de asignarlo a una ruta.',
  TRABAJADOR_SIN_MOTO: 'Este trabajador no tiene moto asignada.',
  TRABAJADOR_CAPACIDAD_INVALIDA: 'Configura la capacidad de la moto entre 1 y 5000 kg en Trabajadores antes de asignarlo.',
}
export function motivoNoAptoReparto(t: TrabajadorReparto): MotivoNoAptoReparto | null {
  if (!t.activo) return 'TRABAJADOR_INACTIVO'
  if (!t.usaMoto) return 'TRABAJADOR_SIN_MOTO'
  if (!Number.isSafeInteger(t.capacidadKg) || t.capacidadKg < 1 || t.capacidadKg > MAX_CAPACIDAD_MOTO_KG) return 'TRABAJADOR_CAPACIDAD_INVALIDA'
  return null
}
export function trabajadorAptoReparto<T extends TrabajadorReparto>(t: T | null | undefined): t is T {
  return !!t && motivoNoAptoReparto(t) === null
}
export class TrabajadorNoAptoRepartoError extends Error {
  constructor(readonly code: MotivoNoAptoReparto) { super(mensajes[code]); this.name = 'TrabajadorNoAptoRepartoError' }
}
export function exigirTrabajadorAptoReparto(t: TrabajadorReparto): void {
  const motivo = motivoNoAptoReparto(t)
  if (motivo) throw new TrabajadorNoAptoRepartoError(motivo)
}

/** Lectura estable frente a ediciones/desactivación de Trabajador. Solo altas,
 * reasignaciones y carga nueva; no retener fila para cerrar misiones históricas.
 * Cuando hay varias filas, adquirirlas en orden por id. */
export async function bloquearTrabajadoresRepartoTx(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
  for (const id of [...new Set(ids)].sort()) {
    await tx.$queryRaw`SELECT id FROM "Trabajador" WHERE id = ${id} FOR SHARE`
  }
}
