import { apiError } from '@/lib/api-response'
import { RecogidaBotellonError, estadoHttpRecogida } from '@/modules/pedidos/domain/services/recogida-botellon'

/** #353: respuesta HTTP para un rechazo de la recogida del botellón; null si el error es otro. */
export function respuestaRecogidaBotellon(error: unknown): Response | null {
  if (!(error instanceof RecogidaBotellonError)) return null
  return apiError(error.message, estadoHttpRecogida(error.code), { code: error.code })
}
