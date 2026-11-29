import type { PrismaClient } from '@prisma/client'
import { startOfDayBogota, endOfDayBogota } from './dates'
import { planificarVentanasReparto, type RangoJornadas } from './comision-reparto-corte'
import { diasDelPeriodo, leerVersionesReparto, type JornadaReparto } from './comision-reparto-historico'
import { leerFuentesComisionRepartidor } from './comision-repartidor'
import { simularRepartoPorVentanas } from './comision-reparto-ventanas'

// Límite técnico del ensayo, no regla de nómina. No hay endpoint ni trabajo programado.
const MAX_DIAS_ENSAYO = 62
const TIMEOUT_ENSAYO_MS = 30000

/** Ejecuta el ensayo en un único snapshot PostgreSQL de solo lectura.
 * No acepta una transacción externa cuya consistencia no se pueda garantizar.
 * No usar para pagar ni como autorización de corte real.
 */
export async function diagnosticarVentanasReparto(
  db: Pick<PrismaClient, '$transaction'>,
  trabajadorId: string,
  desde: string,
  hasta: string,
  corte: string,
) {
  if (!trabajadorId.trim()) throw new Error('Trabajador requerido')
  const plan = planificarVentanasReparto(desde, hasta, corte)
  const dias = (Date.parse(hasta + 'T00:00:00Z') - Date.parse(desde + 'T00:00:00Z')) / 86400000 + 1
  if (dias > MAX_DIAS_ENSAYO) throw new Error('Ensayo limitado a 62 jornadas')
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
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
  }, { isolationLevel: 'RepeatableRead', timeout: TIMEOUT_ENSAYO_MS })
}
