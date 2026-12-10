/**
 * Permiso «puede modificar precios» (#1057, F3 de #1060).
 *
 * Solo las personas con este permiso ponen o corrigen un precio a mano. Se lee de la base en
 * cada operación (nunca del token de sesión) para que revocarlo surta efecto de inmediato.
 * Los precios especiales de cliente/negocio NO son «manual»: se resuelven solos.
 */
import { prisma } from '@/lib/prisma'
import { apiError } from '@/lib/api-response'

export const MENSAJE_SIN_PERMISO_PRECIO =
  'Solo las personas autorizadas pueden modificar precios. Usa el precio de la tabla o pide a quien tiene el permiso que lo corrija.'

/** Leer permiso y rol vigentes juntos para autorizar excepciones de precio. */
export async function leerPermisoPrecios(userId: string | null | undefined): Promise<{ manual: boolean; excepcionMinimo: boolean }> {
  if (!userId) return { manual: false, excepcionMinimo: false }
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { activo: true, puedeModificarPrecios: true, rol: true } })
  const manual = !!u && u.activo && u.puedeModificarPrecios
  return { manual, excepcionMinimo: manual && u?.rol === 'ADMIN' }
}

/** El usuario existe, está activo y tiene el permiso. */
export async function usuarioPuedeModificarPrecios(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { activo: true, puedeModificarPrecios: true } })
  return !!u && u.activo && u.puedeModificarPrecios
}

export function respuestaSinPermisoPrecio(): Response {
  return apiError(MENSAJE_SIN_PERMISO_PRECIO, 403, { code: 'PRECIO_SIN_PERMISO' })
}

/** Alguna línea trae un precio a mano (> 0). Acepta la forma por líneas y la antigua por producto. */
export function hayPrecioManual(
  items: ReadonlyArray<{ precioManual?: number | null }> | undefined,
  preciosManuales?: Record<string, number | null | undefined> | null,
): boolean {
  if (items?.some((i) => typeof i.precioManual === 'number' && i.precioManual > 0)) return true
  return Object.values(preciosManuales ?? {}).some((p) => typeof p === 'number' && p > 0)
}

/**
 * Edición de un pedido existente: un precio a mano que el pedido ya tiene (mismo producto y mismo
 * valor) no es un cambio y no exige el permiso; solo uno nuevo o distinto.
 */
export function hayCambioDePrecioManual(
  nuevos: ReadonlyArray<{ producto: string; precioManual?: number | null }> | undefined,
  actuales: ReadonlyArray<{ producto: string; precio: number; precioOrigen?: string | null }>,
): boolean {
  for (const n of nuevos ?? []) {
    if (typeof n.precioManual !== 'number' || n.precioManual <= 0) continue
    const actual = actuales.find((a) => a.producto === n.producto)
    const igual = !!actual && actual.precioOrigen === 'manual' && Math.abs(actual.precio - n.precioManual) <= 0.005
    if (!igual) return true
  }
  return false
}

/**
 * Cuando quien tiene el permiso fija un precio a mano, esa línea queda MARCADA como autorizada
 * (`autorizadoPorAdmin`, autor y fecha), igual que al corregir un precio. Así las alertas solo
 * señalan los precios a mano que nadie con permiso autorizó (p. ej. una venta de la cola sin conexión).
 */
export async function marcarPreciosManualesAutorizados(pedidoId: string, autorizadoPorId: string, productos?: string[]): Promise<void> {
  await prisma.pedidoItem.updateMany({
    where: { pedidoId, precioOrigen: 'manual', autorizadoPorAdmin: false, ...(productos ? { producto: { in: productos } } : {}) },
    data: { autorizadoPorAdmin: true, autorizadoPorId, autorizadoEn: new Date() },
  })
}

export type ErrorTitularPrecios = 'ACTOR_NO_TITULAR' | 'AUTOCONCESION' | 'ULTIMO_TITULAR' | 'DESTINO_INACTIVO'

/**
 * Quién puede dar o quitar el permiso (R6): solo un titular activo, nunca a sí mismo, nunca a
 * alguien inactivo, y nunca se puede dejar al sistema sin ningún titular activo.
 */
export function resolverCambioTitularPrecios(i: {
  actorId: string
  actorEsTitular: boolean
  destinoId: string
  destinoActivo: boolean
  destinoEraTitular: boolean
  destinoSeraTitular: boolean
  /** Titulares activos distintos del destino. */
  otrosTitularesActivos: number
}): { error?: ErrorTitularPrecios } {
  if (i.destinoSeraTitular === i.destinoEraTitular) return {}
  if (!i.actorEsTitular) return { error: 'ACTOR_NO_TITULAR' }
  if (i.destinoSeraTitular) {
    if (i.actorId === i.destinoId) return { error: 'AUTOCONCESION' }
    if (!i.destinoActivo) return { error: 'DESTINO_INACTIVO' }
    return {}
  }
  return i.otrosTitularesActivos === 0 ? { error: 'ULTIMO_TITULAR' } : {}
}
