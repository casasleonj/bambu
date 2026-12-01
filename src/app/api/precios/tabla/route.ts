import { NextRequest } from 'next/server'
import { requirePermission } from '@/lib/auth-check'
import { getPriceTable } from '@/lib/pricing'
import { userCan } from '@/lib/permissions'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import type { Role } from '@/lib/constants'

export async function GET(_request: NextRequest) {
  // C-SEC-6b: el REPARTIDOR no lee la tabla de precios. #1074: la puerta es `view:pedidos` (quien arma pedidos:
  // admin, asistente y contador). Con `view:productos` se le cerraba también al ASISTENTE, que crea pedidos, y su
  // formulario caía a precios de respaldo que no son los que se cobran.
  const authResult = await requirePermission('view:pedidos')
  if (authResult instanceof Response) return authResult

  try {
    const tabla = await getPriceTable()
    // El `precioMinimo` es el umbral de la alerta antifraude: solo lo ve quien gestiona productos. El asistente
    // recibe la tarifa (para armar el pedido) pero no por debajo de qué precio salta la alerta.
    const role = (authResult.user as { role?: Role } | undefined)?.role
    if (userCan(role, 'view:productos')) return apiSuccess({ tabla })
    const sinUmbral = Object.fromEntries(
      Object.entries(tabla).map(([codigo, filas]) => [codigo, filas.map((f) => ({ ...f, precioMinimo: null }))]),
    )
    return apiSuccess({ tabla: sinUmbral })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching price table:')
    return apiError('Error fetching price table', 500)
  }
}
