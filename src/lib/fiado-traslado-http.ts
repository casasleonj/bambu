/** #865 F3: traduce los errores del motor de traslado a respuestas HTTP estables y sin detalles internos. */
export interface RespuestaTraslado { status: number; code: string; message: string }

const MAPA: Record<string, RespuestaTraslado> = {
  INVALID_TRANSFER_REQUEST: { status: 400, code: 'SOLICITUD_INVALIDA', message: 'Revisa el responsable y el motivo del traslado.' },
  FORBIDDEN_TRANSFER: { status: 403, code: 'SIN_PERMISO', message: 'Solo ADMIN o ASISTENTE pueden trasladar un fiado.' },
  TRANSFER_CONFLICT: { status: 409, code: 'REFERENCIA_DISTINTA', message: 'Esta referencia ya se usó con otros datos. Vuelve a empezar el traslado.' },
  STALE_TRANSFER_VERSION: { status: 409, code: 'SALDO_CAMBIO', message: 'El saldo del pedido cambió. No se trasladó nada; revisa el saldo actual.' },
  STALE_TRANSFER_CASE: { status: 409, code: 'SALDO_CAMBIO', message: 'El caso cambió mientras se trasladaba. No se trasladó nada; revisa el pedido.' },
  STALE_TRANSFER_CLIENT: { status: 409, code: 'SALDO_CAMBIO', message: 'El pedido cambió mientras se trasladaba. No se trasladó nada; revisa el pedido.' },
  EXIGIBLE_MISMATCH: { status: 409, code: 'SALDO_CAMBIO', message: 'El saldo exigible no coincide. No se trasladó nada; revisa el saldo actual.' },
  INELIGIBLE_TRANSFER: { status: 422, code: 'RESPONSABLE_NO_VALIDO', message: 'Ese trabajador no puede recibir este traslado.' },
  TRANSFER_ACTIVATION_BLOCKED: { status: 503, code: 'TRASLADO_NO_ACTIVADO', message: 'El traslado de fiado a un trabajador todavía no está disponible. No se cambió ningún saldo.' },
}

/** `null` si el error no es del traslado (la ruta responde 500 genérico y lo registra). */
export function respuestaDeErrorTraslado(error: unknown): RespuestaTraslado | null {
  const mensaje = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return MAPA[mensaje] ?? null
}
