import type { TransferRequest } from './fiado-traslado-command'

export interface TransferPrincipal {
  id: string
  activo: boolean
  rol: string
}

/** The authenticated actor ID must come from the server session, never the body.
 * Until delegated authorization has a verified evidence flow, fail closed.
 */
export function assertTransferAuthorization(
  request: TransferRequest,
  authenticatedActorId: string,
  principal: TransferPrincipal | null,
) {
  if (!principal || !principal.activo ||
      principal.id !== authenticatedActorId ||
      request.actorId !== authenticatedActorId ||
      request.authorizerId !== authenticatedActorId ||
      !['ADMIN', 'ASISTENTE'].includes(principal.rol)) {
    throw new Error('FORBIDDEN_TRANSFER')
  }
}
