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

const esEspecifico = (r: RangoPrecio) => r.canal !== 'AMBOS'

/**
 * Huecos que la pantalla de precios avisa. Sin rangos por canal se conserva el aviso de siempre
 * (solo huecos entre rangos); con rangos por canal también se avisa si un canal queda sin precio
 * de rango desde cierta cantidad hacia arriba.
 */
export function huecosParaMostrar(activos: RangoPrecio[]): HuecoRango[] {
  const huecos = huecosPorCanal(activos)
  return activos.some(esEspecifico) ? huecos : huecos.filter((h) => h.hasta !== null)
}

/** Une los huecos que son iguales en Punto y en Domicilio para no repetir el mismo aviso. */
export function textoHuecos(huecos: HuecoRango[]): string {
  const rango = (h: HuecoRango) => (h.hasta === null ? `${h.desde}+` : h.desde === h.hasta ? `${h.desde}` : `${h.desde}-${h.hasta}`)
  const porCanal = (c: CanalReal) => huecos.filter((h) => h.canal === c).map(rango)
  const punto = porCanal('PUNTO')
  const domicilio = porCanal('DOMICILIO')
  if (punto.join() === domicilio.join()) return punto.join(', ')
  return [punto.length ? `Punto: ${punto.join(', ')}` : '', domicilio.length ? `Domicilio: ${domicilio.join(', ')}` : ''].filter(Boolean).join(' · ')
}

export interface FilaVistaCanal {
  desde: number
  hasta: number | null
  punto: number | null
  domicilio: number | null
}

/** «Qué paga el cliente» por tramo de cantidad en cada canal, a partir de los rangos activos. */
export function vistaPorCanal(activos: Array<RangoPrecio & { precio: number }>): FilaVistaCanal[] {
  const precioEn = (cantidad: number, canal: CanalReal): number | null => {
    const candidatos = activos
      .filter((r) => (r.canal === 'AMBOS' || r.canal === canal) && r.cantMin <= cantidad && (r.cantMax === null || r.cantMax >= cantidad))
      .sort((a, b) => b.cantMin - a.cantMin || Number(esEspecifico(b)) - Number(esEspecifico(a)))
    return candidatos[0]?.precio ?? null
  }
  const puntos = [...new Set(activos.flatMap((r) => [r.cantMin, ...(r.cantMax === null ? [] : [r.cantMax + 1])]))].sort((a, b) => a - b)
  return puntos.map((desde, i) => ({
    desde,
    hasta: i + 1 < puntos.length ? puntos[i + 1] - 1 : null,
    punto: precioEn(desde, 'PUNTO'),
    domicilio: precioEn(desde, 'DOMICILIO'),
  }))
}

/**
 * Rangos que le valen a un canal: los suyos y los `AMBOS`. Sin canal válido no se filtra nada,
 * así que mientras todos los rangos sean `AMBOS` el resultado es idéntico al de antes.
 */
export function tramosDelCanal<T extends object>(tramos: T[] | undefined, canal: string | undefined): T[] {
  if (!tramos) return []
  if (canal !== 'PUNTO' && canal !== 'DOMICILIO') return tramos
  return tramos.filter((t) => {
    const c = (t as { canal?: string }).canal ?? 'AMBOS'
    return c === 'AMBOS' || c === canal
  })
}
