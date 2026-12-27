import { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { jornadaBogota } from '@/lib/embarque-jornada'

export class OtroEmbarqueEnRutaError extends Error {
  constructor(readonly numero: number) {
    super(`El repartidor ya tiene el embarque ID #${numero} en ruta. Ciérralo antes de enviar otro.`)
  }
}

/** Solo al cambiar ABIERTO -> EN_RUTA, dentro de Serializable y el lock de carga.
 * El timestamp describe el registro en servidor (también en replays offline);
 * no atribuye una hora física no observada al repartidor.
 * MAX incluye viajes cerrados o cancelados con evidencia previa de despacho.
 */
export async function prepararDespachoJornada(tx: Prisma.TransactionClient, id: string, trabajadorId: string) {
  await acquireAdvisoryLockTx(tx, 'SECUENCIA', `embarque-despacho:${trabajadorId}`)
  const otro = await tx.embarque.findFirst({
    where: { trabajadorId, estado: 'EN_RUTA', id: { not: id } },
    select: { numero: true },
  })
  if (otro) throw new OtroEmbarqueEnRutaError(otro.numero)
  const [reloj] = await tx.$queryRaw<{ instante: Date }[]>`SELECT clock_timestamp() AS instante`
  const despachadoAt = reloj.instante
  const jornadaDespacho = jornadaBogota(despachadoAt)
  const maximo = await tx.embarque.aggregate({
    where: { trabajadorId, jornadaDespacho },
    _max: { numeroViajeDia: true },
  })
  return { despachadoAt, jornadaDespacho, numeroViajeDia: (maximo._max.numeroViajeDia ?? 0) + 1 }
}

/** Un snapshot Serializable anterior al lock puede competir por el mismo número.
 * Sólo esta colisión nueva permite reintentar la transacción completa. */
export function colisionConsecutivoDespacho(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false
  const target = error.meta?.target
  return target === 'embarque_repartidor_jornada_viaje_unique' ||
    (Array.isArray(target) && target.length === 3 &&
      ['trabajadorId', 'jornadaDespacho', 'numeroViajeDia'].every(k => target.includes(k)))
}
