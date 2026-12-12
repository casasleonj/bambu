// #630 F4B-1: roles que participan en la producción y cobran comisión por unidad (cada uno con sus propios montos).
// El sellador declara la producción; empacador y entubador solo comisionan por lo ya declarado (F4B-2), sin sumar producción física.
export const ROLES_PRODUCCION = ['SELLADOR', 'EMPACADOR', 'ENTUBADOR'] as const
export type RolProduccion = (typeof ROLES_PRODUCCION)[number]

export function comisionaProduccion(rol: string | null | undefined): rol is RolProduccion {
  return rol === 'SELLADOR' || rol === 'EMPACADOR' || rol === 'ENTUBADOR'
}

/** Tarea que hace cada rol, para rotular su bloque de comisiones. */
export const TAREA_PRODUCCION: Record<RolProduccion, string> = {
  SELLADOR: 'Sellado',
  EMPACADOR: 'Empacado',
  ENTUBADOR: 'Entubado',
}
