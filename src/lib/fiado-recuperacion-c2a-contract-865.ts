import { createHash } from 'node:crypto'
import { z } from 'zod'
import { METODOS_ABONO_DEUDA } from './abono-deuda-caja'

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex')
const hashValido = /^[a-f0-9]{64}$/
const identificador = z.string().trim().min(1).max(160)
const maxCentavos = 9_999_999_999 // Decimal(10,2)
const centavos = z.number().int().positive().max(maxCentavos)
const dia = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
const reporteSchema = z.object({
  cargoId: identificador,
  requestKey: z.string().trim().min(1).max(256),
  actorId: identificador,
  montoCentavos: centavos,
  metodo: z.enum(METODOS_ABONO_DEUDA),
  // Identidad canónica del ingreso en la fuente de evidencia, NO una
  // coincidencia de monto ni un texto libre introducido por quien abona.
  fuenteId: z.string().trim().min(3).max(240).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]+$/),
  evidenciaSha256: z.string().regex(hashValido),
  ocurridoAt: z.string().datetime({ offset: true }),
}).strict()

/** C2a, contrato interno inactivo: normaliza un reporte, sin contabilizarlo.
 * La acreditación de la fuente real es responsabilidad del adaptador
 * autorizado; este contrato no transforma un hash o una referencia en prueba. */
export function prepararReporteRecuperacion865(input: unknown, ahora: Date) {
  const parsed = reporteSchema.safeParse(input)
  if (!parsed.success || !Number.isFinite(+ahora)) throw new Error('RECUPERACION_865_REPORTE_INVALIDO')
  const r = parsed.data
  const ocurrido = new Date(r.ocurridoAt)
  if (!Number.isFinite(+ocurrido) || +ocurrido > +ahora) throw new Error('RECUPERACION_865_REPORTE_INVALIDO')
  const fuenteKey = hash(['RECUPERACION_865_FUENTE', r.fuenteId.toUpperCase()])
  const ocurridoAt = ocurrido.toISOString()
  const fingerprint = hash([r.cargoId, r.requestKey, r.actorId, r.montoCentavos, r.metodo, fuenteKey, r.evidenciaSha256, ocurridoAt])
  return { ...r, ocurridoAt, fuenteKey, fingerprint }
}

export type ReporteRecuperacion865 = ReturnType<typeof prepararReporteRecuperacion865>

/** Datos derivados por el adaptador interno en la transacción. No aceptar
 * estos campos desde una API, ni asumir que la declaración del empleado
 * acredita un ingreso. El modelo sigue cerrado, faltan fuente global y D10. */
export interface ConfirmacionRecuperacion865 {
  pendienteCentavos: number
  confirmadoAt: Date
  fuenteNoContabilizada: boolean
  jornadaAbierta: boolean
  evidenciaVerificacionSha256: string
  versionEsperada: string
  versionActual: string
}

export function proyectarConfirmacionRecuperacion865(reporte: ReporteRecuperacion865, c: ConfirmacionRecuperacion865) {
  const { fuenteKey, fingerprint, ...input } = reporte
  const r = prepararReporteRecuperacion865(input, c.confirmadoAt)
  if (r.fuenteKey !== fuenteKey || r.fingerprint !== fingerprint) throw new Error('RECUPERACION_865_REPORTE_INCONSISTENTE')
  if (c.fuenteNoContabilizada !== true || !hashValido.test(c.evidenciaVerificacionSha256) ||
      c.evidenciaVerificacionSha256 === reporte.evidenciaSha256) throw new Error('RECUPERACION_865_FUENTE_NO_ACREDITADA')
  if (!hashValido.test(c.versionEsperada) || c.versionEsperada !== c.versionActual)
    throw new Error('RECUPERACION_865_VERSION_OBSOLETA')
  if (!Number.isSafeInteger(c.pendienteCentavos) || c.pendienteCentavos > maxCentavos ||
      c.pendienteCentavos < reporte.montoCentavos) throw new Error('RECUPERACION_865_SALDO_INSUFICIENTE')
  // #570: no alterar cierres existentes. C2a solo certificaría un hecho del
  // día en curso. Un reporte antiguo/confirmado tarde queda en revisión
  // hasta acordar el corte contable, sin inventar una fecha de ingreso.
  const fechaContable = dia(c.confirmadoAt)
  if (dia(new Date(reporte.ocurridoAt)) !== fechaContable || c.jornadaAbierta !== true)
    throw new Error('RECUPERACION_865_FECHA_POR_REVISAR')
  const montoCentavos = reporte.montoCentavos
  return { saldoAntes: c.pendienteCentavos, saldoDespues: c.pendienteCentavos - montoCentavos,
    montoCentavos, fechaContable, efectivoCentavos: reporte.metodo === 'EFECTIVO' ? montoCentavos : 0,
    otrosCentavos: reporte.metodo === 'EFECTIVO' ? 0 : montoCentavos }
}
