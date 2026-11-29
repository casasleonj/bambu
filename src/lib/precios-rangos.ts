/**
 * Reglas puras de los rangos de precio por canal (#1056, F2 de #1060).
 *
 * Un rango dice desde/hasta cuántas unidades aplica y a qué canal (`AMBOS` = Punto y
 * Domicilio). Para cada canal, el conjunto efectivo son sus rangos más los `AMBOS`, y ese
 * conjunto no debe cruzarse ni dejar huecos desde la unidad 1.
 */
import type { CanalTarifa } from '@/modules/pedidos/domain/types'

export interface RangoPrecio {
  id?: string
  canal: CanalTarifa
  cantMin: number
  cantMax: number | null
}

export type CanalReal = 'PUNTO' | 'DOMICILIO'
export const CANALES_REALES: readonly CanalReal[] = ['PUNTO', 'DOMICILIO']

export interface HuecoRango {
  canal: CanalReal
  desde: number
  /** null = sin límite superior. */
  hasta: number | null
}

/** Texto corto de un rango: «4-9», «10+», y el canal solo si no es «AMBOS». */
export function etiquetaRango(r: Pick<RangoPrecio, 'cantMin' | 'cantMax' | 'canal'>): string {
  const base = r.cantMax === null ? `${r.cantMin}+` : `${r.cantMin}-${r.cantMax}`
  return r.canal === 'AMBOS' ? base : `${base} ${r.canal === 'PUNTO' ? 'Punto' : 'Domicilio'}`
}

/** Dos rangos compiten por una misma cantidad en algún canal. */
export function rangosSeCruzan(a: RangoPrecio, b: RangoPrecio): boolean {
  const comparten = a.canal === b.canal || a.canal === 'AMBOS' || b.canal === 'AMBOS'
  if (!comparten) return false
  const aTermina = a.cantMax ?? Number.POSITIVE_INFINITY
  const bTermina = b.cantMax ?? Number.POSITIVE_INFINITY
  return a.cantMin <= bTermina && b.cantMin <= aTermina
}

/** Primer rango activo con el que se cruza el nuevo (se ignora `ignorarId`, p. ej. la fila que se reactiva). */
export function buscarCruce(nuevo: RangoPrecio, activos: RangoPrecio[], ignorarId?: string): RangoPrecio | null {
  return activos.find((r) => r.id !== ignorarId && rangosSeCruzan(nuevo, r)) ?? null
}

/** Cantidades sin rango para cada canal, desde la unidad 1 hasta sin límite. */
export function huecosPorCanal(activos: RangoPrecio[]): HuecoRango[] {
  const huecos: HuecoRango[] = []
  for (const canal of CANALES_REALES) {
    const efectivos = activos
      .filter((r) => r.canal === 'AMBOS' || r.canal === canal)
      .sort((a, b) => a.cantMin - b.cantMin)
    if (efectivos.length === 0) continue // sin rangos el producto usa su precio base: no es un hueco
    let siguiente = 1
    for (const r of efectivos) {
      if (r.cantMin > siguiente) huecos.push({ canal, desde: siguiente, hasta: r.cantMin - 1 })
      if (r.cantMax === null) { siguiente = Number.POSITIVE_INFINITY; break }
      siguiente = Math.max(siguiente, r.cantMax + 1)
    }
    if (Number.isFinite(siguiente)) huecos.push({ canal, desde: siguiente, hasta: null })
  }
  return huecos
}
