/**
 * #1245: nombre visible de cada producto para los mensajes de error. Usa el nombre guardado en
 * Productos; si la consulta falla o el producto no aparece, usa la etiqueta fija del código.
 * Solo lectura.
 */
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { PRODUCT_LABELS } from '@/shared/domain'

export async function nombresDeProductos(codigos: ReadonlyArray<string>): Promise<Record<string, string>> {
  const nombres: Record<string, string> = {}
  for (const codigo of codigos) {
    if (Object.prototype.hasOwnProperty.call(PRODUCT_LABELS, codigo)) {
      nombres[codigo] = PRODUCT_LABELS[codigo as keyof typeof PRODUCT_LABELS]
    }
  }
  if (codigos.length === 0) return nombres
  try {
    const filas = await prisma.producto.findMany({ where: { codigo: { in: [...codigos] } }, select: { codigo: true, nombre: true } })
    for (const fila of filas) if (fila.nombre) nombres[fila.codigo] = fila.nombre
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : 'Unknown' }, 'No se pudieron leer los nombres de productos; se usan las etiquetas fijas')
  }
  return nombres
}
