// #1306 y observación 5 de la QA del PR #1316 (#1029): quién usa Producción.
// Decisiones del PO: la asistente usa Producción (ve y registra; corregir sigue siendo solo del admin, FASE F);
// el sellador solo lee su propio historial («el sellador A ve lo del sellador A»).
import { ROLES, type Role } from './constants'

/** Ver el stock del día, los equipos y registrar producción. */
export const ROLES_GESTION_PRODUCCION: Role[] = [ROLES.ADMIN, ROLES.ASISTENTE]
/** Leer el historial: la gestión completa, y el sellador solo el suyo. */
export const ROLES_LECTURA_PRODUCCION: Role[] = [ROLES.ADMIN, ROLES.ASISTENTE, ROLES.SELLADOR]

type BuscaTrabajador = { trabajador: { findFirst(args: { where: { userId: string }; select: { id: true } }): Promise<{ id: string } | null> } }

/**
 * Para un SELLADOR, el único trabajador cuyo historial puede leer: el vinculado a su usuario.
 * `null` = no es sellador (sin restricción). Un sellador sin ficha vinculada recibe un id imposible: no ve nada.
 */
export async function trabajadorVisibleProduccion(db: BuscaTrabajador, user: { id?: string; role?: string }): Promise<string | null> {
  if (user.role !== ROLES.SELLADOR) return null
  if (!user.id) return SIN_TRABAJADOR
  const propio = await db.trabajador.findFirst({ where: { userId: user.id }, select: { id: true } })
  return propio?.id ?? SIN_TRABAJADOR
}
const SIN_TRABAJADOR = '__sin_trabajador_vinculado__'
