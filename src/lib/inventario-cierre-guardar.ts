// #1029 HU-03-B (decisiones del dueño 22-dic) — qué inventario final guarda el cierre y cuándo se marca para revisión.
// - Se guarda el número calculado por el servidor (conteo − salidas + entradas, nunca negativo), no el de la pantalla.
//   Si la pantalla trae otro número, algo salió mientras cerraban: 409 para que recargue.
// - Si no cuadra con lo esperado, o el cálculo dio menos de cero, el cierre no se frena: exige una justificación
//   («cerrar y marcar») y el producto queda marcado para la lista de revisión. Lógica pura.
import type { ProductoInventario } from './salidas-fabrica'

type PorProductoParcial = Partial<Record<ProductoInventario, number>>

export class InventarioCambioError extends Error {
  readonly code = 'INVENTARIO_CAMBIO'
  constructor(readonly impacto: Partial<Record<ProductoInventario, { antes: number; ahora: number }>>) {
    super('INVENTARIO_CAMBIO')
  }
}

export class JustificacionInventarioError extends Error {
  readonly code = 'JUSTIFICACION_INVENTARIO_REQUERIDA'
  constructor(readonly productos: ProductoInventario[]) {
    super('JUSTIFICACION_INVENTARIO_REQUERIDA')
  }
}

export class InventarioSinEvidenciaError extends Error {
  readonly code = 'INVENTARIO_SIN_EVIDENCIA'
  constructor(readonly productos: ProductoInventario[]) { super('INVENTARIO_SIN_EVIDENCIA') }
}

export interface ProductoMarcado {
  producto: ProductoInventario
  /** Inventario guardado − esperado: negativo = faltan, positivo = sobran. */
  diferencia: number
  /** Cuánto dio el cálculo por debajo de 0 (0 si no). */
  negativoPor: number
}

export function resolverInventarioAGuardar(p: {
  inventario: Partial<Record<ProductoInventario, { valor: number; negativoPor: number; incierta?: true }>>
  declarado: PorProductoParcial
  esperado: Record<ProductoInventario, number>
  justificacion: string | null | undefined
}): { stockFin: PorProductoParcial; marcados: ProductoMarcado[]; justificacion: string | null } {
  const sinEvidencia = (Object.keys(p.inventario) as ProductoInventario[]).filter(producto => p.inventario[producto]?.incierta)
  if (sinEvidencia.length) throw new InventarioSinEvidenciaError(sinEvidencia)
  const stockFin: PorProductoParcial = { ...p.declarado }
  const cambios: InventarioCambioError['impacto'] = {}
  const marcados: ProductoMarcado[] = []
  for (const producto of Object.keys(p.inventario) as ProductoInventario[]) {
    const calc = p.inventario[producto]!
    const declarado = p.declarado[producto]
    if (declarado !== undefined && declarado !== calc.valor) cambios[producto] = { antes: declarado, ahora: calc.valor }
    stockFin[producto] = calc.valor
    const diferencia = calc.valor - p.esperado[producto]
    if (diferencia !== 0 || calc.negativoPor > 0) marcados.push({ producto, diferencia, negativoPor: calc.negativoPor })
  }
  if (Object.keys(cambios).length > 0) throw new InventarioCambioError(cambios)
  const justificacion = p.justificacion?.trim() || null
  if (marcados.length > 0 && !justificacion) throw new JustificacionInventarioError(marcados.map((m) => m.producto))
  return { stockFin, marcados, justificacion: marcados.length > 0 ? justificacion : null }
}
