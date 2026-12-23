/**
 * #444 (épica #447): devueltas + cambios + rotas de un producto no pueden superar lo
 * cargado en el embarque. Lógica pura: se valida ANTES de procesar nada, así un
 * rechazo no deja efectos y el embarque sigue en ruta. El mensaje dice qué corregir.
 */
import { PRODUCT_LABELS } from '@/shared/domain/value-objects'
import type { ProductCode } from '@/shared/domain/value-objects'

export interface RetornoProducto { producto: string; devueltas: number; cambios: number; rotas: number }

export function validarRetornosContraCarga(
  cargas: Array<{ producto: string; cargadas: number }>,
  retornos: RetornoProducto[],
): void {
  const cargadas = new Map<string, number>()
  for (const c of cargas) cargadas.set(c.producto, (cargadas.get(c.producto) ?? 0) + c.cargadas)
  const excesos: string[] = []
  for (const r of retornos) {
    const total = (r.devueltas || 0) + (r.cambios || 0) + (r.rotas || 0)
    const carga = cargadas.get(r.producto) ?? 0
    if (total > carga) {
      const nombre = PRODUCT_LABELS[r.producto as ProductCode] ?? r.producto
      excesos.push(`${nombre}: devueltas ${r.devueltas || 0} + cambios ${r.cambios || 0} + rotas ${r.rotas || 0} = ${total}, pero se cargaron ${carga}`)
    }
  }
  if (excesos.length) {
    throw new Error(`RETORNOS_EXCEDEN_CARGA: ${excesos.join('; ')}. Corrige la conciliación: lo que vuelve no puede superar lo cargado.`)
  }
}
