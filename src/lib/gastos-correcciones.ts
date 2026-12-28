// #755: correcciones documentadas de registros cerrados, sin mover dinero.
import { clavesHuellaGasto, MEDIOS_GASTO, medioGastoDeclarado, persistirMedioGasto } from './gastos-medios'
import { createHash } from 'node:crypto'
import { Prisma, type CorreccionGasto, type Gasto, type PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { dayInBogota, startOfDayInBogota } from './date-helpers'
import { acquireAdvisoryLockTx } from './locks'
import { esCategoriaPersonal } from './gastos-categorias'
import { logAudit } from './audit'

const dinero = z.union([z.string().regex(/^\d{1,8}(?:\.\d{1,2})?$/), z.number().positive().max(99_999_999.99)])
  .transform(n => new Prisma.Decimal(n)).refine(n => n.gt(0) && n.lte('99999999.99') && n.decimalPlaces() <= 2, 'Importe inválido')
const comunes = {
  solicitudId: z.string().uuid(), revision: z.number().int().nonnegative(), versionGasto: z.number().int().nonnegative(),
  motivo: z.string().trim().min(5).max(450), evidencia: z.string().trim().min(3).max(500), confirmarRegistroOriginal: z.literal(true),
}
export const CorreccionGastoSchema = z.discriminatedUnion('tipo', [
  z.object({ ...comunes, tipo: z.literal('IMPORTE'), monto: dinero }).strict(),
  z.object({ ...comunes, tipo: z.literal('MEDIO'), metodoPago: z.enum(MEDIOS_GASTO) }).strict(),
  z.object({ ...comunes, tipo: z.literal('ANULAR') }).strict(),
])
export class CorreccionGastoError extends Error {
  constructor(readonly code: string, mensaje: string, readonly status = 409) { super(mensaje) }
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const huellaOriginal = (g: Gasto) => hash(JSON.stringify(g, clavesHuellaGasto(g)))
export function esGastoProtegido(g: Pick<Gasto, 'categoria' | 'descripcion' | 'esPagoPersonal' | 'trabajadorId' | 'embarqueId'> & { nominaId?: string | null }) {
  return esCategoriaPersonal(g.categoria) || g.esPagoPersonal || g.trabajadorId !== null || g.embarqueId !== null || Boolean(g.nominaId) || g.descripcion.startsWith('Reversión nómina anulada -')
}
export type LecturaGastos = Pick<Prisma.TransactionClient, 'gasto' | 'correccionGasto'>
/** Una consulta por conjunto; nunca una por fila. Orden explícito, sin APIs de Prisma posteriores a v6. */
export async function ultimasCorreccionesGastos(db: LecturaGastos, where: Prisma.GastoWhereInput) {
  const rows = await db.correccionGasto.findMany({ where: { gasto: where }, orderBy: [{ gastoId: 'asc' }, { revision: 'desc' }] })
  const mapa = new Map<string, CorreccionGasto>()
  for (const row of rows) if (!mapa.has(row.gastoId)) mapa.set(row.gastoId, row)
  return mapa
}
export function proyectarGasto<T extends { id: string; monto: unknown; metodoPago?: string | null; fueraDeCaja?: boolean }>(g: T, ajustes: ReadonlyMap<string, CorreccionGasto>) {
  const a = ajustes.get(g.id)
  const original = medioGastoDeclarado(g.metodoPago, g.fueraDeCaja)
  return { ...g, monto: a?.montoNuevo ?? g.monto,
    fueraDeCaja: a ? a.fueraDeCajaNuevo : Boolean(g.fueraDeCaja),
    metodoPago: a ? medioGastoDeclarado(a.metodoNuevo, a.fueraDeCajaNuevo) : original,
    montoOriginal: g.monto, metodoPagoOriginal: original ?? null,
    revisionAjuste: a?.revision ?? 0, anuladoPorAjuste: a?.anuladoNuevo ?? false }
}
/** Debe usarse en el mismo snapshot que lista/conteo; solo suma el delta de la ÚLTIMA revisión. */
export async function resumenGastosVigentes(db: LecturaGastos, where: Prisma.GastoWhereInput) {
  const [base, ajustes] = await Promise.all([
    db.gasto.aggregate({ where, _sum: { monto: true } }),
    db.correccionGasto.findMany({ where: { gasto: where }, include: { gasto: { select: { monto: true } } }, orderBy: [{ gastoId: 'asc' }, { revision: 'desc' }] }),
  ])
  let total = new Prisma.Decimal(base._sum.monto ?? 0)
  const ultimas = new Map<string, CorreccionGasto>()
  for (const a of ajustes) if (!ultimas.has(a.gastoId)) { ultimas.set(a.gastoId, a); total = total.plus(a.montoNuevo.minus(a.gasto.monto)) }
  return { total, ultimas }
}
export async function sumarGastosVigentes(db: LecturaGastos, where: Prisma.GastoWhereInput) {
  return (await resumenGastosVigentes(db, where)).total
}
const evidenciaSchema = z.object({ gastosDelDia: z.array(z.object({ id: z.string(), monto: z.number().finite(), metodoPago: z.string().nullable().optional() })) })
export function evidenciaGastoAlCierre(reporte: Prisma.JsonValue | null, id: string) {
  let valor: unknown = reporte
  if (typeof reporte === 'string') { try { valor = JSON.parse(reporte) } catch { valor = null } }
  const parsed = evidenciaSchema.safeParse(valor)
  const fila = parsed.success ? parsed.data.gastosDelDia.find(g => g.id === id) : undefined
  return fila ? { estado: 'VERIFICABLE' as const, monto: fila.monto, metodoPago: fila.metodoPago ?? null }
    : { estado: 'NO_VERIFICABLE' as const }
}
async function origenVerificable(tx: Prisma.TransactionClient, g: Gasto) {
  if (esGastoProtegido(g) || g.metodoPago === 'BONO' || g.anuladoAt || !g.monto.gt(0)) return false
  if (g.createdById) return true
  return Boolean(await tx.historial.findFirst({ where: { entidad: 'Gasto', registroId: g.id, accion: 'CREATE', usuarioId: { not: null } }, select: { id: true } }))
}
export async function leerEstadoCorreccionGasto(tx: Prisma.TransactionClient, id: string) {
  const gasto = await tx.gasto.findUnique({ where: { id } })
  if (!gasto) throw new CorreccionGastoError('GASTO_NO_ENCONTRADO', 'Gasto no encontrado.', 404)
  const [cierre, ultima, origen] = await Promise.all([
    tx.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(dayInBogota(gasto.fecha)) } }),
    tx.correccionGasto.findFirst({ where: { gastoId: id }, orderBy: { revision: 'desc' } }),
    origenVerificable(tx, gasto),
  ])
  const compatible = !ultima || ultima.huellaOriginal === huellaOriginal(gasto)
  return { gasto, cierre, ultima, origenVerificable: origen, originalCompatible: compatible,
    vigente: proyectarGasto(gasto, new Map(ultima ? [[id, ultima]] : [])),
    evidenciaCierre: evidenciaGastoAlCierre(cierre?.reporte ?? null, id) }
}
export async function registrarCorreccionGasto(db: PrismaClient, id: string, raw: unknown, actorId: string) {
  const input = CorreccionGastoSchema.parse(raw)
  const solicitudHuella = hash(JSON.stringify({ gastoId: id, ...input, ...('monto' in input ? { monto: input.monto.toFixed(2) } : {}) }))
  return db.$transaction(async tx => {
    const actor = await tx.user.findUnique({ where: { id: actorId }, select: { rol: true, activo: true } })
    if (actor?.rol !== 'ADMIN' || !actor.activo) throw new CorreccionGastoError('GASTO_AJUSTE_SIN_PERMISO', 'Solo un administrador activo puede registrar el ajuste.', 403)
    const indice = await tx.gasto.findUnique({ where: { id }, select: { fecha: true } })
    if (!indice) throw new CorreccionGastoError('GASTO_NO_ENCONTRADO', 'Gasto no encontrado.', 404)
    await acquireAdvisoryLockTx(tx, 'CIERRE', startOfDayInBogota(dayInBogota(indice.fecha)).toISOString())
    const repetida = await tx.correccionGasto.findUnique({ where: { solicitudId: input.solicitudId } })
    if (repetida) {
      if (repetida.gastoId !== id || repetida.autorizadoPorId !== actorId || repetida.solicitudHuella !== solicitudHuella) {
        throw new CorreccionGastoError('GASTO_AJUSTE_SOLICITUD_CONFLICTO', 'La solicitud ya se usó con otros datos. Consulta el historial.')
      }
      const actual = await leerEstadoCorreccionGasto(tx, id)
      return { correccion: repetida, deduped: true, vigente: actual.vigente }
    }
    const estado = await leerEstadoCorreccionGasto(tx, id)
    const { gasto, ultima, cierre } = estado
    if (!cierre) throw new CorreccionGastoError('GASTO_DIA_ABIERTO', 'Este día está abierto. Usa la corrección habitual.', 422)
    if (!estado.origenVerificable) throw new CorreccionGastoError('GASTO_ORIGEN_NO_VERIFICABLE', 'No se puede verificar un gasto operativo corregible. Consulta el origen del movimiento.', 422)
    if (!estado.originalCompatible) throw new CorreccionGastoError('GASTO_ORIGINAL_CAMBIO', 'El registro original cambió fuera de este procedimiento. Requiere conciliación.')
    if (gasto.version !== input.versionGasto || (ultima?.revision ?? 0) !== input.revision) {
      throw new CorreccionGastoError('GASTO_AJUSTE_CONFLICTO', 'Hay una versión más reciente. Consulta el gasto antes de registrar otro ajuste.')
    }
    const montoAnterior = ultima?.montoNuevo ?? gasto.monto
    const metodoAnterior = ultima ? ultima.metodoNuevo : gasto.metodoPago
    const fueraDeCajaAnterior = ultima ? ultima.fueraDeCajaNuevo : gasto.fueraDeCaja
    const medioAnterior = medioGastoDeclarado(metodoAnterior, fueraDeCajaAnterior)
    const anuladoAnterior = ultima?.anuladoNuevo ?? false
    const montoNuevo = input.tipo === 'ANULAR' ? new Prisma.Decimal(0) : input.tipo === 'IMPORTE' ? input.monto : montoAnterior
    const medioCambio = input.tipo === 'MEDIO' ? persistirMedioGasto(input.metodoPago) : null
    const metodoNuevo = medioCambio ? medioCambio.metodoPago : metodoAnterior
    const fueraDeCajaNuevo = medioCambio ? medioCambio.fueraDeCaja : fueraDeCajaAnterior
    const medioNuevo = medioGastoDeclarado(metodoNuevo, fueraDeCajaNuevo)
    const anuladoNuevo = input.tipo === 'ANULAR' || (input.tipo === 'MEDIO' && anuladoAnterior)
    if (montoAnterior.eq(montoNuevo) && medioAnterior === medioNuevo && anuladoAnterior === anuladoNuevo) {
      throw new CorreccionGastoError('GASTO_AJUSTE_SIN_CAMBIOS', 'La corrección debe cambiar el registro vigente.', 422)
    }
    const correccion = await tx.correccionGasto.create({ data: {
      gastoId: id, revision: input.revision + 1, tipo: input.tipo, montoAnterior, montoNuevo, metodoAnterior, metodoNuevo, fueraDeCajaAnterior, fueraDeCajaNuevo,
      anuladoAnterior, anuladoNuevo, motivo: input.motivo, evidencia: input.evidencia,
      autorizadoPorId: actorId, solicitudId: input.solicitudId, solicitudHuella,
      versionGasto: gasto.version, huellaOriginal: huellaOriginal(gasto),
    } })
    await logAudit({ entidad: 'CorreccionGasto', registroId: correccion.id, accion: 'CREATE', usuarioId: actorId,
      datos: { tipo: 'CORRECCION_GASTO_CERRADO', gastoId: id, cierreId: cierre.id, revision: correccion.revision,
        motivo: input.motivo, evidencia: input.evidencia, fechaEfectiva: gasto.fecha.toISOString(),
        antes: { monto: montoAnterior.toFixed(2), metodoPago: medioAnterior, anulado: anuladoAnterior },
        despues: { monto: montoNuevo.toFixed(2), metodoPago: medioNuevo, anulado: anuladoNuevo },
        evidenciaCierre: estado.evidenciaCierre, sinMovimientoDeDinero: true } }, tx)
    return { correccion, deduped: false, vigente: proyectarGasto(gasto, new Map([[id, correccion]])) }
  }, { isolationLevel: 'ReadCommitted', timeout: 15_000 })
}

export function correccionGastoParaDTO<T extends { metodoAnterior: string | null; metodoNuevo: string | null; fueraDeCajaAnterior?: boolean; fueraDeCajaNuevo?: boolean }>(a: T) {
  return { ...a, metodoAnterior: medioGastoDeclarado(a.metodoAnterior, a.fueraDeCajaAnterior),
    metodoNuevo: medioGastoDeclarado(a.metodoNuevo, a.fueraDeCajaNuevo) }
}
export async function leerNovedadesGastosCierre(db: PrismaClient, inicio: Date, fin: Date, corte: Date) {
  return db.$transaction(async tx => {
    const where = { gasto: { fecha: { gte: inicio, lt: fin } }, createdAt: { gt: corte } }
    const [filas, total] = await Promise.all([
      tx.correccionGasto.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
        include: { gasto: { select: { descripcion: true, fecha: true } }, autorizadoPor: { select: { nombre: true, username: true } } } }),
      tx.correccionGasto.count({ where }),
    ])
    return { filas: filas.map(correccionGastoParaDTO), total }
  }, { isolationLevel: 'RepeatableRead' })
}
