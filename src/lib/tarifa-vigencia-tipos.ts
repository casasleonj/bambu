// Tipos y reglas puras del cambio de tarifa que rige desde hoy, sin dependencias de servidor (los usa también la pantalla).
export const VIGENCIAS_TARIFA = ['HOY', 'MANANA'] as const
export type VigenciaTarifa = (typeof VIGENCIAS_TARIFA)[number]
export function esVigenciaTarifa(v: unknown): v is VigenciaTarifa {
  return typeof v === 'string' && (VIGENCIAS_TARIFA as readonly string[]).includes(v)
}

type Monto = number | string | { toString(): string }
const centavos = (v: Monto | null | undefined): number => Math.round(Number(v ?? 0) * 100)

/** Los mismos campos que guarda el historial de tarifas (`datos_tarifa_trabajador_1010`). */
export interface DatosTarifaTrabajador {
  rol: string
  tipoPago: string
  usaMoto: boolean
  comPacaAgua: Monto
  comPacaHielo: Monto
  comBotellon: Monto
  comRepartAgua: Monto
  comRepartHielo: Monto
  comRepartBotellon: Monto
}
const MONTOS = ['comPacaAgua', 'comPacaHielo', 'comBotellon', 'comRepartAgua', 'comRepartHielo', 'comRepartBotellon'] as const

/** ¿El cambio crea una versión nueva en el historial de tarifas? (rol, tipo de pago, moto o alguna tarifa). */
export function cambiaTarifa(antes: DatosTarifaTrabajador, despues: DatosTarifaTrabajador): boolean {
  return antes.rol !== despues.rol || String(antes.tipoPago) !== String(despues.tipoPago) || Boolean(antes.usaMoto) !== Boolean(despues.usaMoto)
    || MONTOS.some((c) => centavos(antes[c]) !== centavos(despues[c]))
}

export type MotivoSoloManana = 'CAJA_CERRADA' | 'PAGADO_SUPERA' | 'REPARTO_SUPERA_TOTAL'

export interface ImpactoTarifaHoy {
  dia: string
  cajaCerrada: boolean
  /** Comisión de producción del trabajador hoy (todas sus partes), antes y con la tarifa nueva. */
  comisionAntes: number
  comisionDespues: number
  /** Lo ya pagado hoy por producción (no se toca). */
  pagado: number
  pendienteDespues: number
  producciones: {
    produccionId: string
    turno: string
    antes: number
    despues: number
    items: { producto: string; unidades: number; antes: number; despues: number }[]
  }[]
  requiereConfirmacion: boolean
  permiteHoy: boolean
  motivoSoloManana: MotivoSoloManana | null
}
