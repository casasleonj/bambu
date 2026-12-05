/** #865 / #1060 D10 (maqueta M3 aprobada 3-dic-2026): motivo categorizado y segunda aprobación del traslado. */

export const CATEGORIAS_TRASLADO = ['NO_COBRO_REPARTIDOR', 'NO_AVISO_ADMINISTRACION', 'OTRO'] as const
export type CategoriaTraslado = (typeof CATEGORIAS_TRASLADO)[number]

export const ETIQUETA_CATEGORIA: Record<CategoriaTraslado, string> = {
  NO_COBRO_REPARTIDOR: 'No cobró el repartidor',
  NO_AVISO_ADMINISTRACION: 'No se avisó desde administración',
  OTRO: 'Otro',
}

/** El motivo que se guarda: la categoría legible y, si hay, el detalle. «Otro» exige detalle. */
export function componerMotivo(categoria: CategoriaTraslado, detalle?: string | null): string | null {
  const texto = detalle?.trim() ?? ''
  if (categoria === 'OTRO' && !texto) return null
  return texto ? `${ETIQUETA_CATEGORIA[categoria]}: ${texto}` : ETIQUETA_CATEGORIA[categoria]
}

/** Roles de trabajador que cuentan como administrativos para la segunda aprobación (en producción: `ADMIN`). */
export const ROLES_TRABAJADOR_ADMINISTRATIVOS: readonly string[] = ['ADMIN', 'ASISTENTE']

/**
 * Decisión por delegación del PO (revisable): la segunda aprobación es obligatoria solo si el responsable
 * es quien autoriza o tiene rol administrativo. Hoy esa aprobación no existe, así que el traslado se bloquea.
 */
export function requiereSegundaAprobacion(trabajador: { rol: string; userId: string | null }, actorId: string): boolean {
  return trabajador.userId === actorId || ROLES_TRABAJADOR_ADMINISTRATIVOS.includes(trabajador.rol)
}
