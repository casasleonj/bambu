import { nombresDeProductos } from '@/lib/productos-nombres'
import {
  CODIGO_PRECIO_NO_RESUELTO,
  PrecioNoResueltoError,
  mensajePrecioNoResuelto,
  type ContextoPrecioNoResuelto,
} from '../domain/services/precio-no-resuelto.service'

/** #1245: traduce `PrecioNoResueltoError` a la respuesta 422 con los nombres de los productos. */
export async function mapPrecioNoResueltoError(
  error: unknown,
  contexto: ContextoPrecioNoResuelto,
): Promise<{ status: 422; code: typeof CODIGO_PRECIO_NO_RESUELTO; message: string; productos: string[] } | null> {
  if (!(error instanceof PrecioNoResueltoError)) return null
  const nombres = await nombresDeProductos(error.productos)
  return {
    status: 422,
    code: CODIGO_PRECIO_NO_RESUELTO,
    message: mensajePrecioNoResuelto(error.productos, nombres, contexto),
    productos: error.productos,
  }
}
