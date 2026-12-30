import { createHash } from 'node:crypto'
import { PORCENTAJES_AUTORIZABLES, TOPE_CONJUNTO_PORCENTAJE } from './descuento-deuda-plan-dias'

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex')
const maxCentavos = 9_999_999_999
const money = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= maxCentavos
const id = (s: string) => typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= 160
const fecha = (d: Date) => d instanceof Date && Number.isFinite(+d)
const dia = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

/** C2b: solo hechos internos derivados del pago, nunca campos confiados al
 * cliente. Una liquidación pendiente no es recuperación. El producto sigue
 * inactivo hasta acreditar y enlazar la liquidación en una única transacción. */
export interface LiquidacionDeduccion865 {
  tipo: 'NOMINA' | 'COMISION'
  pagoId: string
  trabajadorId: string
  estado: 'PENDIENTE' | 'PAGADA'
  fechaPago: Date | null
  brutoCentavos: number
  otrasDeduccionesCentavos: number
  descuentosDeudaOrdinariaCentavos: number
  deducciones865Centavos: number
  netoAntesRedondeoCentavos: number
  /** Exclusivamente la retención de fiado, no el egreso de la liquidación. */
  recuperacionYaReconocida: boolean
}
export interface DeduccionFiado865 {
  cargoId: string
  trabajadorId: string
  pendienteCentavos: number
  exigibleCentavos: number
  montoCentavos: number
}
export interface AutorizacionDeduccion865 {
  id: string
  trabajadorId: string
  porcentaje: number
  registradaAt: Date
  revocadaAt: Date | null
}
export function proyectarDeduccionPagada865(input: {
  liquidacion: LiquidacionDeduccion865
  autorizacion: AutorizacionDeduccion865 | null
  deudas: readonly DeduccionFiado865[]
  ahora: Date
  jornadaAbierta: boolean
}) {
  const { liquidacion: l, autorizacion: a, deudas, ahora } = input
  if (!id(l.pagoId) || !id(l.trabajadorId) || !['NOMINA', 'COMISION'].includes(l.tipo) || !fecha(ahora) ||
      ![l.brutoCentavos,l.otrasDeduccionesCentavos,l.descuentosDeudaOrdinariaCentavos,l.deducciones865Centavos,l.netoAntesRedondeoCentavos].every(money))
    throw new Error('DEDUCCION_865_LIQUIDACION_INVALIDA')
  if (l.estado !== 'PAGADA' || !l.fechaPago || !fecha(l.fechaPago) || +l.fechaPago > +ahora)
    throw new Error('DEDUCCION_865_PAGO_NO_ACREDITADO')
  if (l.recuperacionYaReconocida !== false) throw new Error('DEDUCCION_865_FUENTE_REUTILIZADA')
  if (dia(l.fechaPago) !== dia(ahora) || input.jornadaAbierta !== true) throw new Error('DEDUCCION_865_FECHA_POR_REVISAR')
  if (!a || !id(a.id) || a.trabajadorId !== l.trabajadorId || !fecha(a.registradaAt) || +a.registradaAt > +l.fechaPago ||
      a.revocadaAt !== null || !(PORCENTAJES_AUTORIZABLES as readonly number[]).includes(a.porcentaje))
    throw new Error('DEDUCCION_865_AUTORIZACION_INVALIDA')
  if (!deudas.length || new Set(deudas.map(d => d.cargoId)).size !== deudas.length ||
      deudas.some(d => !id(d.cargoId) || d.trabajadorId !== l.trabajadorId || ![d.pendienteCentavos,d.exigibleCentavos,d.montoCentavos].every(money) ||
        d.montoCentavos <= 0 || d.exigibleCentavos > d.pendienteCentavos || d.montoCentavos > d.exigibleCentavos))
    throw new Error('DEDUCCION_865_SALDO_INSUFICIENTE')
  const sum = deudas.reduce((n,d) => n + d.montoCentavos, 0)
  if (!money(sum) || sum !== l.deducciones865Centavos || l.brutoCentavos - l.otrasDeduccionesCentavos - l.descuentosDeudaOrdinariaCentavos - sum !== l.netoAntesRedondeoCentavos)
    throw new Error('DEDUCCION_865_LIQUIDACION_INCONSISTENTE')
  // #569: base disponible tras otros descuentos de la liquidación.
  // Las deudas ordinarias ya comprometidas consumen el mismo límite.
  const base = Math.max(0,l.brutoCentavos-l.otrasDeduccionesCentavos)
  const tope = Math.floor(base * Math.min(a.porcentaje,TOPE_CONJUNTO_PORCENTAJE) / 10_000) * 100
  if (l.descuentosDeudaOrdinariaCentavos + sum > tope) throw new Error('DEDUCCION_865_TOPE_CONJUNTO')
  const cargos = [...deudas].sort((x,y) => x.cargoId.localeCompare(y.cargoId)).map(d => ({
    cargoId:d.cargoId,saldoAntes:d.pendienteCentavos,saldoDespues:d.pendienteCentavos-d.montoCentavos,montoCentavos:d.montoCentavos,
  }))
  const fuenteKey = hash(['DEDUCCION_865',l.tipo,l.pagoId])
  const fingerprint = hash([fuenteKey,l.trabajadorId,a.id,l.fechaPago.toISOString(),l.brutoCentavos,l.otrasDeduccionesCentavos,l.descuentosDeudaOrdinariaCentavos,l.netoAntesRedondeoCentavos,cargos])
  return { fuenteKey,fingerprint,autorizacionId:a.id,fechaContable:dia(l.fechaPago),descuentoCentavos:sum,cargos,
    // Retención de remuneración: no crea AbonoDeuda ni ingreso de caja.
    ingresoCajaCentavos:0,topeCentavos:tope }
}
