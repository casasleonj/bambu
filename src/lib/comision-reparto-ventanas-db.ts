import type { Prisma, PrismaClient } from '@prisma/client'
import { startOfDayBogota, endOfDayBogota } from './dates'
import { planificarVentanasReparto, type RangoJornadas } from './comision-reparto-corte'
import { diasDelPeriodo, leerVersionesReparto, type JornadaReparto } from './comision-reparto-historico'
import { leerFuentesComisionRepartidor } from './comision-repartidor'
import { simularRepartoPorVentanas } from './comision-reparto-ventanas'

// Límites técnicos del ensayo, no reglas de nómina.
const MAX_DIAS_ENSAYO = 62
const TIMEOUT_ENSAYO_MS = 30000

function validarEnsayo(trabajadorId: string, desde: string, hasta: string, corte: string) {
  if (!trabajadorId.trim()) throw new Error('Trabajador requerido')
  const plan = planificarVentanasReparto(desde, hasta, corte)
  const dias = (Date.parse(hasta + 'T00:00:00Z') - Date.parse(desde + 'T00:00:00Z')) / 86400000 + 1
  if (dias > MAX_DIAS_ENSAYO) throw new Error('Ensayo limitado a 62 jornadas')
  return plan
}

/** Ensayo exclusivamente no liquidable dentro de la transacción del consumidor.
 * No abre transacción ni escribe. El llamador conserva propiedad, timeout y reintentos.
 * Rechaza READ COMMITTED: los lectores por jornada y período no pueden mezclar snapshots.
 * La comprobación SQL no convierte un PrismaClient en TransactionClient: invocar solo
 * dentro del callback de una transacción interactiva. No autoriza pagar.
 */
export async function diagnosticarVentanasRepartoEnTransaccion(
  tx: Prisma.TransactionClient,
  trabajadorId: string,
  desde: string,
  hasta: string,
  corte: string,
) {
  const plan = validarEnsayo(trabajadorId, desde, hasta, corte)
  const [nivel] = await tx.$queryRaw<{ aislamiento: string }[]>`SELECT current_setting('transaction_isolation') AS aislamiento`
  if (!nivel || !['repeatable read', 'serializable'].includes(nivel.aislamiento)) {
    throw new Error('El diagnóstico requiere RepeatableRead o Serializable')
  }
  const leer = (r: RangoJornadas) =>
    leerFuentesComisionRepartidor(tx, trabajadorId, startOfDayBogota(r.desde), endOfDayBogota(r.hasta))
  const versiones = plan.ventanas.length ? await leerVersionesReparto(tx, trabajadorId, hasta) : []
  const previo = plan.previo ? { ...plan.previo, ...await leer(plan.previo) } : null
  const ventanas = []
  for (const v of plan.ventanas) {
    const jornadas: JornadaReparto[] = []
    for (const dia of diasDelPeriodo(v.desde, v.hasta)) {
      jornadas.push({ dia, ...await leer({ desde: dia, hasta: dia }) })
    }
    ventanas.push({ ...v, jornadas, canonico: await leer(v) })
  }
  const periodoCanonico = await leer({ desde, hasta })
  return simularRepartoPorVentanas({ trabajadorId, desde, hasta, corte, versiones, previo, ventanas, periodoCanonico })
}

/** Entrada autónoma del diagnóstico: un único snapshot READ ONLY.
 * No usar para pagar ni como autorización de corte real.
 */
export async function diagnosticarVentanasReparto(
  db: Pick<PrismaClient, '$transaction'>,
  trabajadorId: string,
  desde: string,
  hasta: string,
  corte: string,
) {
  validarEnsayo(trabajadorId, desde, hasta, corte)
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    return diagnosticarVentanasRepartoEnTransaccion(tx, trabajadorId, desde, hasta, corte)
  }, { isolationLevel: 'RepeatableRead', timeout: TIMEOUT_ENSAYO_MS })
}
