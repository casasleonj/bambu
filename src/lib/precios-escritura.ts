import type { Prisma } from '@prisma/client'

/**
 * #1056: deja el usuario que hace el cambio en la transacción (`app.user_id`) para que el
 * diario de versiones de tarifa (trigger de la base) lo registre. Solo vale dentro de la
 * transacción actual. Sin usuario no hace nada y la versión queda sin autor.
 */
export async function fijarUsuarioDeCambio(tx: Prisma.TransactionClient, usuarioId: string | undefined): Promise<void> {
  if (!usuarioId) return
  await tx.$executeRaw`SELECT set_config('app.user_id', ${usuarioId}, true)`
}
