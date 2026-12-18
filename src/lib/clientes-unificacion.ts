import type { Prisma } from '@prisma/client'

type AliasDb = Pick<Prisma.TransactionClient, 'clienteUnificacion'>

export class ClienteUnificadoError extends Error {
  readonly code = 'CLIENTE_UNIFICADO'
  constructor(readonly destinoId: string) {
    super('La ficha fue unificada. Abre la ficha vigente y revisa los datos antes de guardar.')
  }
}

/** Solo lecturas. Nunca reescribir con esto una huella o un comando pendiente. */
export async function clienteIdDeLectura(db: AliasDb, id: string): Promise<string> {
  const alias = await db.clienteUnificacion.findUnique({ where: { origenId: id }, select: { destinoId: true } })
  return alias?.destinoId ?? id
}

export async function exigirClienteNoUnificado(db: AliasDb, id: string): Promise<void> {
  const actual = await clienteIdDeLectura(db, id)
  if (actual !== id) throw new ClienteUnificadoError(actual)
}

export async function clienteDeClaveAnterior(db: AliasDb, offlineId: string): Promise<string | null> {
  const alias = await db.clienteUnificacion.findUnique({ where: { offlineIdOrigen: offlineId }, select: { destinoId: true } })
  return alias?.destinoId ?? null
}
