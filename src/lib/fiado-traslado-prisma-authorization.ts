import { Prisma } from '@prisma/client'
import { assertTransferAuthorization, type TransferPrincipal } from './fiado-traslado-authorization'
import type { TransferRequest } from './fiado-traslado-command'

/** Internal transaction helper. Caller supplies the authenticated server-session
 * identity, not an actor ID taken from the request body. No endpoint is enabled.
 */
export async function authorizeTransferInTransaction(
  tx: Prisma.TransactionClient,
  request: TransferRequest,
  authenticatedActorId: string,
): Promise<void> {
  const [principal] = await tx.$queryRaw<TransferPrincipal[]>`
    SELECT id, activo, rol::text AS rol FROM "User"
    WHERE id = ${authenticatedActorId} FOR SHARE
  `
  assertTransferAuthorization(request, authenticatedActorId, principal ?? null)
}
