import { NextRequest } from 'next/server'
import { requireCronSecret } from '@/lib/cron-auth'
import { apiSuccess } from '@/lib/api-response'
import { logger } from '@/lib/logger'

/**
 * POST /api/cron/generar-deudas-trabajador — DESACTIVADO (#1060 F4a, decisión D1 del PO).
 *
 * Antes este cron convertía solo los fiados de más de N días en `DeudaTrabajador` del repartidor del
 * embarque, sin que nadie lo decidiera y sin ligar la deuda al pedido (#865). Ahora esa decisión la toma
 * una persona: abre el caso en `POST /api/pedidos/[id]/responsabilidad` y lo resuelve eligiendo al
 * responsable (F4b). La ruta se conserva solo para que un programador externo, si lo hubiera, reciba
 * una respuesta clara en lugar de un 404: NO lee pedidos ni crea deudas. Las deudas ya creadas no se tocan.
 */
export async function POST(request: NextRequest) {
  const authError = requireCronSecret(request)
  if (authError) return authError

  logger.warn({ ruta: 'cron/generar-deudas-trabajador' }, 'Cron desactivado (#1060 F4a): no se crean deudas automáticas')
  return apiSuccess({
    deshabilitado: true,
    message: 'Desactivado: las deudas de trabajador ya no se crean automáticamente (#1060 F4a). Abre el caso del pedido para resolverlo.',
    candidatas: 0,
    nuevas: [],
    saltados: [],
  })
}
