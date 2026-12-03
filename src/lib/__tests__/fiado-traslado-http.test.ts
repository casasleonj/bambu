import { describe, it, expect } from 'vitest'
import { respuestaDeErrorTraslado } from '../fiado-traslado-http'

describe('#865 F3 · errores del traslado → HTTP', () => {
  it.each([
    ['INVALID_TRANSFER_REQUEST', 400, 'SOLICITUD_INVALIDA'],
    ['FORBIDDEN_TRANSFER', 403, 'SIN_PERMISO'],
    ['TRANSFER_CONFLICT', 409, 'REFERENCIA_DISTINTA'],
    ['STALE_TRANSFER_VERSION', 409, 'SALDO_CAMBIO'],
    ['EXIGIBLE_MISMATCH', 409, 'SALDO_CAMBIO'],
    ['INELIGIBLE_TRANSFER', 422, 'RESPONSABLE_NO_VALIDO'],
    ['TRANSFER_ACTIVATION_BLOCKED', 503, 'TRASLADO_NO_ACTIVADO'],
  ])('%s → %i %s', (mensaje, status, code) => {
    expect(respuestaDeErrorTraslado(new Error(mensaje))).toMatchObject({ status, code })
  })
  it('un error ajeno no se traduce y los mensajes no exponen SQL ni ids', () => {
    expect(respuestaDeErrorTraslado(new Error('connection reset'))).toBeNull()
    expect(respuestaDeErrorTraslado(null)).toBeNull()
    for (const m of ['TRANSFER_ACTIVATION_BLOCKED', 'STALE_TRANSFER_VERSION', 'FORBIDDEN_TRANSFER']) {
      expect(respuestaDeErrorTraslado(new Error(m))?.message).not.toMatch(/SQL|cmx|trigger|Prisma/i)
    }
  })
})
