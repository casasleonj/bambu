// #630 F4B-1: tarifa de comisión de producción vigente EN LA FECHA del registro (no la de hoy).
// Fuente: ledger `ComisionTarifaVersion` (ámbito TRABAJADOR), resuelto con `resolverVersionTarifa`. Un cambio de tarifa rige desde el
// día siguiente (ver `diaVigenciaNormal`), así que corregir un registro anterior no lo reprecia con la tarifa nueva.
import type { Prisma } from '@prisma/client'
import { resolverVersionTarifa, type VersionTarifa } from './comision-tarifa-version'

export interface TarifasProduccion {
  comPacaAgua: number
  comPacaHielo: number
  comBotellon: number
}

export type TarifaProduccionAplicada =
  | (TarifasProduccion & { origen: 'VERSION'; fechaVigencia: string; versionId: string })
  | (TarifasProduccion & { origen: 'ACTUAL'; fechaVigencia: null; versionId: null })

/** La versión de esa fecha existe pero no se puede interpretar: no se inventa otra tarifa, se bloquea el cálculo. */
export class TarifaNoInterpretableError extends Error {
  constructor(public readonly dia: string, public readonly versionId: string) {
    super('TARIFA_NO_INTERPRETABLE')
    this.name = 'TarifaNoInterpretableError'
  }
}

const aNumero = (v: unknown): number | null => {
  const n = Number(v)
  return typeof v === 'string' && Number.isFinite(n) ? n : null
}

/**
 * Resuelve la tarifa de producción de un trabajador para `dia` (YYYY-MM-DD, día comercial de Bogotá).
 * - Con versión registrada y legible para ese día: esa tarifa (`origen: 'VERSION'`).
 * - Sin evidencia (día anterior al registro del trabajador): la tarifa `actual` (`origen: 'ACTUAL'`), para que el aviso sea explícito.
 * - Versión ilegible: lanza `TarifaNoInterpretableError`.
 */
export function tarifaProduccionDelDia(
  versiones: readonly VersionTarifa[],
  trabajadorId: string,
  dia: string,
  actual: TarifasProduccion,
): TarifaProduccionAplicada {
  const r = resolverVersionTarifa(versiones, 'TRABAJADOR', trabajadorId, dia)
  if (r.estado === 'SIN_EVIDENCIA') {
    return { ...actual, origen: 'ACTUAL', fechaVigencia: null, versionId: null }
  }
  if (r.estado === 'NO_INTERPRETABLE') throw new TarifaNoInterpretableError(dia, r.versionId)
  if (!('comPacaAgua' in r.datos)) throw new TarifaNoInterpretableError(dia, r.versionId)
  const agua = aNumero(r.datos.comPacaAgua)
  const hielo = aNumero(r.datos.comPacaHielo)
  const botellon = aNumero(r.datos.comBotellon)
  if (agua === null || hielo === null || botellon === null) throw new TarifaNoInterpretableError(dia, r.versionId)
  return { comPacaAgua: agua, comPacaHielo: hielo, comBotellon: botellon, origen: 'VERSION', fechaVigencia: r.fechaVigencia, versionId: r.versionId }
}

type TxVersiones = Pick<Prisma.TransactionClient, 'comisionTarifaVersion'>

/** Lee la versión que rige `dia` para el trabajador (la más reciente con vigencia ≤ día) y resuelve su tarifa. */
export async function resolverTarifaProduccion(
  tx: TxVersiones,
  trabajadorId: string,
  dia: string,
  actual: TarifasProduccion,
): Promise<TarifaProduccionAplicada> {
  const versiones = await tx.comisionTarifaVersion.findMany({
    where: { ambito: 'TRABAJADOR', trabajadorId, fechaVigencia: { lte: new Date(`${dia}T00:00:00Z`) } },
    orderBy: [{ fechaVigencia: 'desc' }, { id: 'desc' }],
    take: 1,
  })
  return tarifaProduccionDelDia(versiones, trabajadorId, dia, actual)
}

/** Varios trabajadores/días a la vez (historial): una sola consulta, resolución en memoria. */
export async function resolverTarifasProduccionLote(
  tx: TxVersiones,
  pares: ReadonlyArray<{ trabajadorId: string; dia: string }>,
): Promise<Map<string, TarifaProduccionAplicada | null>> {
  const salida = new Map<string, TarifaProduccionAplicada | null>()
  if (pares.length === 0) return salida
  const ids = [...new Set(pares.map(p => p.trabajadorId))]
  const maxDia = pares.reduce((m, p) => (p.dia > m ? p.dia : m), pares[0].dia)
  const versiones = await tx.comisionTarifaVersion.findMany({
    where: { ambito: 'TRABAJADOR', trabajadorId: { in: ids }, fechaVigencia: { lte: new Date(`${maxDia}T00:00:00Z`) } },
    orderBy: [{ fechaVigencia: 'asc' }, { id: 'asc' }],
    take: 5001,
  })
  const truncado = versiones.length > 5000
  for (const p of pares) {
    const clave = `${p.trabajadorId}|${p.dia}`
    if (salida.has(clave)) continue
    if (truncado) { salida.set(clave, null); continue }
    try {
      const propias = versiones.filter(v => v.trabajadorId === p.trabajadorId)
      const r = tarifaProduccionDelDia(propias, p.trabajadorId, p.dia, { comPacaAgua: 0, comPacaHielo: 0, comBotellon: 0 })
      salida.set(clave, r)
    } catch (e) {
      if (!(e instanceof TarifaNoInterpretableError)) throw e
      salida.set(clave, null)
    }
  }
  return salida
}

/** Forma pública (API/UI): qué tarifa se aplicó. `null` cuando no se pudo determinar (nada que mostrar). */
export type ResumenTarifaProduccion =
  | { origen: 'VERSION'; fechaVigencia: string; comPacaAgua: number; comPacaHielo: number; comBotellon: number }
  | { origen: 'ACTUAL' }

export function resumenTarifa(t: TarifaProduccionAplicada): ResumenTarifaProduccion {
  return t.origen === 'VERSION'
    ? { origen: 'VERSION', fechaVigencia: t.fechaVigencia, comPacaAgua: t.comPacaAgua, comPacaHielo: t.comPacaHielo, comBotellon: t.comBotellon }
    : { origen: 'ACTUAL' }
}
