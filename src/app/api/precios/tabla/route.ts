import { NextRequest } from 'next/server'
import { requirePermission } from '@/lib/auth-check'
import { getPriceTable } from '@/lib/pricing'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'

export async function GET(_request: NextRequest) {
  // C-SEC-6b: el REPARTIDOR no lee la tabla de precios. #1074: la puerta es `view:pedidos` (quien arma pedidos:
  // admin, asistente y contador). Con `view:productos` se le cerraba también al ASISTENTE, que crea pedidos, y su
  // formulario caía a precios de respaldo que no son los que se cobran.
  const authResult = await requirePermission('view:pedidos')
  if (authResult instanceof Response) return authResult

  try {
    const tabla = await getPriceTable()
    // #1197 (opción C, decisión del PO 2026-12-12): quien arma pedidos recibe también el `precioMinimo`, para que el
    // formulario le diga la cifra («Mínimo para domicilio: $2.300») antes de guardar y no solo el rechazo del
    // servidor. El servidor sigue exigiendo el mínimo en crear y editar.
    return apiSuccess({ tabla })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching price table:')
    return apiError('Error fetching price table', 500)
  }
}
