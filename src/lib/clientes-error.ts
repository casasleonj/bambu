import { apiError } from './api-response'
import { ClienteUnificadoError } from './clientes-unificacion'
import { esTelefonoClienteOcupado, TelefonoClienteOcupadoError } from './clientes-telefono'

export function respuestaErrorCliente(error: unknown, rol?: string | null): Response | null {
  const puedeConsultar = ['ADMIN', 'ASISTENTE', 'CONTADOR'].includes(rol ?? '')
  const dbUnificado = error instanceof Error && /CLIENTE_UNIFICADO/.test(error.message)
  if (error instanceof ClienteUnificadoError || dbUnificado) {
    return apiError('La ficha fue unificada. Abre la ficha vigente y revisa los datos antes de guardar.', 409, { code: 'CLIENTE_UNIFICADO',
      ...(puedeConsultar && error instanceof ClienteUnificadoError ? { clienteVigenteId: error.destinoId } : {}) })
  }
  if (esTelefonoClienteOcupado(error)) {
    return apiError('Ese teléfono ya está registrado. Corrígelo o consulta la ficha existente.', 409, {
      code: 'CLIENTE_TELEFONO_DUPLICADO',
      ...(puedeConsultar && error instanceof TelefonoClienteOcupadoError && error.existente
        ? { clienteExistente: error.existente } : {}),
    })
  }
  return null
}
