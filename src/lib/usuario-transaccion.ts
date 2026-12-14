/** Lo mínimo del cliente de la transacción (los servicios del cierre de embarque usan tipos propios). */
export interface TxConConsulta {
  $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>
}

/**
 * Deja el usuario de la sesión en la transacción actual (`app.user_id`, solo vale dentro de ella).
 * Lo leen triggers de la base:
 * - #1056: el diario de versiones de tarifa registra quién hizo el cambio.
 * - #1222 fase 2: «quién registró» de Pago, Abono e IngresoSaldoFavor. La base ignora el valor que
 *   mande la app y usa este, así que el campo no se puede falsear ni cambiar después.
 * Sin usuario no hace nada y la fila queda sin autor (nunca bloquea la escritura).
 */
export async function fijarUsuarioDeCambio(
  tx: TxConConsulta,
  usuarioId: string | null | undefined,
): Promise<void> {
  if (!usuarioId) return
  await tx.$queryRaw`SELECT set_config('app.user_id', ${usuarioId}, true)`
}
