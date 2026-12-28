// Operación administrativa explícita #755. No se invoca desde la aplicación.
import { clavesHuellaGasto } from './gastos-medios'
import { createHash } from 'node:crypto'
import type { Gasto, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { logAudit } from './audit'
import { acquireAdvisoryLockTx } from './locks'
import { dayInBogota, startOfDayInBogota } from './date-helpers'
import { esCategoriaPersonal } from './gastos-categorias'

export const FUENTE_EFECTIVO_HISTORICO = 'https://github.com/casasleonj/bambu/issues/755#issuecomment-7677348273'
export class ConciliacionGastosError extends Error {}
const sha256 = (texto: string) => createHash('sha256').update(texto).digest('hex')
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/)
const instante = z.string().datetime({ offset: true })
const entradaSchema = z.object({
  id: z.string().min(1), version: z.number().int().nonnegative(),
  fecha: instante, createdAt: instante, huella: hashSchema,
}).strict()

export const PlanGastosHistoricosSchema = z.object({
  formato: z.literal('gastos-755-v1'), fuentePO: z.literal(FUENTE_EFECTIVO_HISTORICO),
  conexion: hashSchema, corteCreacion: instante, generadoEn: instante,
  gastos: z.array(entradaSchema),
}).strict().superRefine((plan, ctx) => {
  if (new Set(plan.gastos.map(g => g.id)).size !== plan.gastos.length) {
    ctx.addIssue({ code: 'custom', message: 'El plan repite un ID' })
  }
  if (new Date(plan.corteCreacion) > new Date(plan.generadoEn) ||
      plan.gastos.some(g => new Date(g.createdAt) > new Date(plan.corteCreacion))) {
    ctx.addIssue({ code: 'custom', message: 'El plan contiene una fecha fuera del corte de creación' })
  }
})
export type PlanGastosHistoricos = z.infer<typeof PlanGastosHistoricosSchema>

/** Identidad de destino sin exponer credenciales. La contraseña no participa. */
export function identidadConexionGastos(url: string): string {
  const u = new URL(url)
  if (!['postgres:', 'postgresql:'].includes(u.protocol)) throw new ConciliacionGastosError('Se requiere PostgreSQL')
  // En poolers compartidos el usuario enruta al proyecto. Omitirlo permitiría
  // confundir dos proyectos con el mismo host, puerto y nombre de base.
  return sha256(JSON.stringify([u.hostname, u.port || '5432', u.pathname, u.username, u.searchParams.get('schema') || 'public']))
}

function huellaGasto(gasto: Gasto): string {
  // Todos los campos escalares, incluido updatedAt. No publicar el contenido
  // del registro en el plan; tampoco aceptar una edición que no subió versión.
  return sha256(JSON.stringify(gasto, clavesHuellaGasto(gasto)))
}

function motivoExclusion(gasto: Gasto): string | null {
  if (gasto.fueraDeCaja || gasto.metodoPago !== null) return 'MEDIO_DECLARADO'
  if (gasto.anuladoAt !== null) return 'ANULADO'
  if (!gasto.monto.greaterThan(0)) return 'SIN_DESEMBOLSO_POSITIVO'
  if (gasto.esPagoPersonal || gasto.trabajadorId || gasto.embarqueId || gasto.nominaId ||
      esCategoriaPersonal(gasto.categoria) || gasto.descripcion.startsWith('Reversión nómina anulada -')) return 'OTRO_MODULO'
  return null
}

/** Censo de solo lectura; no aplica ni deduce una autorización productiva. */
export async function prepararGastosHistoricos(db: PrismaClient, conexion: string, corteCreacion: string) {
  const corte = instante.parse(corteCreacion)
  if (new Date(corte) > new Date()) throw new ConciliacionGastosError('El corte de creación no puede ser futuro')
  hashSchema.parse(conexion)
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const registros = await tx.gasto.findMany({ where: { createdAt: { lte: new Date(corte) } }, orderBy: { id: 'asc' } })
    const excluidos: Record<string, number> = {}
    const gastos: PlanGastosHistoricos['gastos'] = []
    for (const gasto of registros) {
      const motivo = motivoExclusion(gasto)
      if (motivo) excluidos[motivo] = (excluidos[motivo] ?? 0) + 1
      else gastos.push({ id: gasto.id, version: gasto.version, fecha: gasto.fecha.toISOString(), createdAt: gasto.createdAt.toISOString(), huella: huellaGasto(gasto) })
    }
    const plan = PlanGastosHistoricosSchema.parse({ formato: 'gastos-755-v1', fuentePO: FUENTE_EFECTIVO_HISTORICO, conexion, corteCreacion: corte, generadoEn: new Date().toISOString(), gastos })
    return { plan, excluidos }
  }, { isolationLevel: 'RepeatableRead' })
}

const evidenciaSchema = z.object({
  tipo: z.literal('CONCILIACION_HISTORICA_MEDIO_755'), fuentePO: z.literal(FUENTE_EFECTIVO_HISTORICO),
  huellaAntes: hashSchema, huellaDespues: hashSchema,
})

/**
 * Misma transacción para todos los IDs y su auditoría. Por defecto solo valida.
 * El caller verifica el hash del archivo revisado y la autorización de producción.
 * Nunca escribe en CierreDia, importes, fecha efectiva o creador del gasto.
 */
export async function conciliarGastosHistoricos(db: PrismaClient, entrada: unknown, opciones: {
  conexion: string; usuarioId: string; soloValidar?: boolean; autorizacion?: string;
}) {
  const plan = PlanGastosHistoricosSchema.parse(entrada)
  if (plan.conexion !== opciones.conexion) throw new ConciliacionGastosError('El plan pertenece a otra conexión')
  const soloValidar = opciones.soloValidar !== false
  if (!soloValidar && !opciones.autorizacion?.trim()) throw new ConciliacionGastosError('Se requiere referencia de autorización para aplicar')
  const huellaPlan = sha256(JSON.stringify(plan))
  return db.$transaction(async tx => {
    if (soloValidar) await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const actor = await tx.user.findUnique({ where: { id: opciones.usuarioId }, select: { rol: true, activo: true } })
    if (!actor?.activo || actor.rol !== 'ADMIN') throw new ConciliacionGastosError('Se requiere un administrador activo')
    const dias = [...new Set(plan.gastos.map(g => startOfDayInBogota(dayInBogota(new Date(g.fecha))).toISOString()))].sort()
    // Orden estable entre planes superpuestos. Los locks son los mismos de
    // correcciones y cierre, sin abrir transacciones anidadas.
    for (const dia of dias) await acquireAdvisoryLockTx(tx, 'CIERRE', dia)
    const resultado = { previstos: plan.gastos.length, aplicados: 0, yaAplicados: 0, modificadosDespues: 0, soloValidar }
    for (const previsto of [...plan.gastos].sort((a, b) => a.id.localeCompare(b.id))) {
      if (!soloValidar) await tx.$queryRaw`SELECT id FROM "Gasto" WHERE id = ${previsto.id} FOR UPDATE`
      const gasto = await tx.gasto.findUnique({ where: { id: previsto.id } })
      if (!gasto) throw new ConciliacionGastosError('Falta un registro del plan; volver a censar')
      const auditId = `755-medio-${sha256(`${FUENTE_EFECTIVO_HISTORICO}:${gasto.id}`)}`
      const anterior = await tx.historial.findUnique({ where: { id: auditId } })
      if (anterior) {
        const evidencia = evidenciaSchema.safeParse(JSON.parse(anterior.datos))
        if (anterior.entidad !== 'Gasto' || anterior.registroId !== gasto.id || anterior.accion !== 'UPDATE' ||
            !evidencia.success || evidencia.data.huellaAntes !== previsto.huella) throw new ConciliacionGastosError('Auditoría histórica incompatible con el plan')
        resultado.yaAplicados++
        if (huellaGasto(gasto) !== evidencia.data.huellaDespues) resultado.modificadosDespues++
        continue // Un reintento jamás restaura una corrección posterior.
      }
      if (motivoExclusion(gasto) || gasto.version !== previsto.version ||
          gasto.fecha.toISOString() !== previsto.fecha || gasto.createdAt.toISOString() !== previsto.createdAt ||
          gasto.createdAt > new Date(plan.corteCreacion) || huellaGasto(gasto) !== previsto.huella) {
        throw new ConciliacionGastosError('El registro cambió desde el censo; no se aplicó el plan')
      }
      if (soloValidar) continue
      const cambio = await tx.gasto.updateMany({
        where: { id: gasto.id, version: previsto.version, metodoPago: null, fueraDeCaja: false },
        data: { metodoPago: 'EFECTIVO', version: { increment: 1 } },
      })
      if (cambio.count !== 1) throw new ConciliacionGastosError('Conflicto al conciliar el registro')
      const despues = await tx.gasto.findUniqueOrThrow({ where: { id: gasto.id } })
      await logAudit({
        id: auditId, entidad: 'Gasto', registroId: gasto.id, accion: 'UPDATE', usuarioId: opciones.usuarioId,
        datos: {
          tipo: 'CONCILIACION_HISTORICA_MEDIO_755', fuentePO: FUENTE_EFECTIVO_HISTORICO,
          autorizacion: opciones.autorizacion, huellaPlan, huellaAntes: previsto.huella, huellaDespues: huellaGasto(despues),
          antes: { metodoPago: null, version: gasto.version },
          despues: { metodoPago: 'EFECTIVO', version: despues.version },
          preservado: { monto: gasto.monto.toFixed(2), fecha: gasto.fecha.toISOString(), createdAt: gasto.createdAt.toISOString(), createdById: gasto.createdById },
        },
      }, tx)
      resultado.aplicados++
    }
    return resultado
  }, { isolationLevel: soloValidar ? 'RepeatableRead' : 'ReadCommitted', timeout: 30_000 })
}
