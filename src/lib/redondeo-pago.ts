import type { Prisma } from '@prisma/client'

/**
 * #1029 HU-06 — Redondeo a la centena del efectivo que se entrega al trabajador.
 *
 * La empresa no maneja monedas de $50: el efectivo va en monedas de $100, $200, $500, $1.000 y billetes desde $2.000, así que
 * todo pago en efectivo es múltiplo de $100. La comisión liquidada NO cambia (sigue exacta); lo que cambia es lo entregado, y la
 * diferencia pasa al siguiente pago del mismo trabajador (decisión del PO: «Pasa al siguiente pago»).
 *
 * Orden aprobado: primero se suma el saldo pendiente del pago anterior, luego se redondea a la centena más cercana (la mitad sube).
 * Solo el EFECTIVO se redondea; Nequi, transferencia y Daviplata pagan exacto con el saldo aplicado, lo que deja el saldo en cero.
 *
 * Signos: `ajuste` = entregado − neto (positivo: se entregó de más). `saldoAFavor` = lo que la empresa le debe al trabajador por
 * redondeos (positivo) o lo que él debe (negativo) = −Σ ajustes. Todo en centavos enteros para no perder precisión.
 */

export type MetodoPagoRedondeo = 'EFECTIVO' | 'TRANSFERENCIA' | 'NEQUI' | 'DAVIPLATA'

export const CENTENA_CENTAVOS = 10_000

/** Centena más cercana, la mitad hacia arriba; nunca negativo (no se le «entrega» dinero negativo a nadie). */
export function redondearCentenaCentavos(centavos: number): number {
  if (!Number.isInteger(centavos)) throw new Error('redondearCentenaCentavos espera centavos enteros')
  if (centavos <= 0) return 0
  return Math.floor((centavos + CENTENA_CENTAVOS / 2) / CENTENA_CENTAVOS) * CENTENA_CENTAVOS
}

export interface EntregaRedondeo {
  /** Lo que le toca exacto hoy (sin el saldo anterior): comisión − descuento de deudas. */
  netoCentavos: number
  /** Saldo de redondeo antes de este pago (positivo: a favor del trabajador). */
  saldoAnteriorCentavos: number
  /** Neto + saldo anterior: lo que habría que entregar si existieran todas las monedas. */
  objetivoCentavos: number
  /** Lo que sale de la mano (o se transfiere). En efectivo es múltiplo de $100. */
  entregadoCentavos: number
  /** entregado − neto: lo que se guarda en el pago. */
  ajusteCentavos: number
  /** Saldo que queda para el próximo pago (positivo: a favor del trabajador). */
  saldoQuedaCentavos: number
  /** Si este pago se redondea (solo efectivo). */
  redondea: boolean
}

export function calcularEntregaRedondeo(entrada: { netoCentavos: number; saldoAnteriorCentavos: number; metodo: MetodoPagoRedondeo }): EntregaRedondeo {
  const { netoCentavos, saldoAnteriorCentavos, metodo } = entrada
  if (!Number.isInteger(netoCentavos) || !Number.isInteger(saldoAnteriorCentavos)) throw new Error('calcularEntregaRedondeo espera centavos enteros')
  if (netoCentavos < 0) throw new Error('El neto de un pago no puede ser negativo')
  const objetivoCentavos = netoCentavos + saldoAnteriorCentavos
  const redondea = metodo === 'EFECTIVO'
  const entregadoCentavos = redondea ? redondearCentenaCentavos(objetivoCentavos) : Math.max(0, objetivoCentavos)
  return {
    netoCentavos,
    saldoAnteriorCentavos,
    objetivoCentavos,
    entregadoCentavos,
    ajusteCentavos: entregadoCentavos - netoCentavos,
    saldoQuedaCentavos: objetivoCentavos - entregadoCentavos,
    redondea,
  }
}

const centavos = (v: Prisma.Decimal | number | null | undefined) => Math.round(Number(v ?? 0) * 100)

type TxRedondeo = Pick<Prisma.TransactionClient, 'pagoComisionRepartidor' | 'nomina'>

/** Solo las nóminas PAGADAS mueven el saldo: una pendiente no se ha entregado y una anulada devolvió lo entregado. */
const NOMINA_CUENTA_EN_SALDO = { estado: 'PAGADA' } as const

/**
 * Saldo de redondeo del trabajador (positivo: a favor de él). Una sola cuenta por trabajador, sin importar el concepto del pago:
 * suma los ajustes de sus pagos de comisión y de sus nóminas pagadas (parte 2: sueldos y nómina en efectivo).
 * Al pagar, leerlo DESPUÉS de `bloquearDeudasTrabajador`: ese candado por trabajador también ordena los pagos que mueven el saldo.
 */
export async function saldoRedondeoTrabajadorCentavos(tx: TxRedondeo, trabajadorId: string): Promise<number> {
  const [comisiones, nominas] = await Promise.all([
    tx.pagoComisionRepartidor.aggregate({ where: { trabajadorId }, _sum: { ajusteRedondeo: true } }),
    tx.nomina.aggregate({ where: { trabajadorId, ...NOMINA_CUENTA_EN_SALDO }, _sum: { ajusteRedondeo: true } }),
  ])
  return 0 - centavos(comisiones._sum.ajusteRedondeo) - centavos(nominas._sum.ajusteRedondeo) // 0 − x evita un −0 sin ajustes
}

/** Saldo vigente de varios trabajadores (centavos; positivo a favor de cada uno). */
export async function saldosRedondeoCentavos(tx: TxRedondeo, trabajadorIds: readonly string[]): Promise<Map<string, number>> {
  const ids = [...new Set(trabajadorIds)]
  const resultado = new Map<string, number>(ids.map((id) => [id, 0]))
  if (ids.length === 0) return resultado
  const [comisiones, nominas] = await Promise.all([
    tx.pagoComisionRepartidor.groupBy({ by: ['trabajadorId'], where: { trabajadorId: { in: ids } }, _sum: { ajusteRedondeo: true } }),
    tx.nomina.groupBy({ by: ['trabajadorId'], where: { trabajadorId: { in: ids }, ...NOMINA_CUENTA_EN_SALDO }, _sum: { ajusteRedondeo: true } }),
  ])
  for (const g of [...comisiones, ...nominas]) resultado.set(g.trabajadorId, (resultado.get(g.trabajadorId) ?? 0) - centavos(g._sum.ajusteRedondeo))
  return resultado
}

/**
 * Suma, por trabajador, los ajustes de los pagos (comisión o nómina pagada) registrados DESPUÉS de cada instante dado.
 * Sirve para reconstruir hacia atrás el saldo que dejó un pago: saldo después de él = saldo vigente + ajustes posteriores.
 */
async function ajustesPosterioresCentavos(tx: TxRedondeo, desde: readonly { trabajadorId: string; instante: Date }[]): Promise<Map<string, number>> {
  const resultado = new Map<string, number>()
  if (desde.length === 0) return resultado
  const [comisiones, nominas] = await Promise.all([
    tx.pagoComisionRepartidor.findMany({
      where: { OR: desde.map((u) => ({ trabajadorId: u.trabajadorId, createdAt: { gt: u.instante } })), NOT: { ajusteRedondeo: 0 } },
      select: { trabajadorId: true, ajusteRedondeo: true },
    }),
    tx.nomina.findMany({
      where: { OR: desde.map((u) => ({ trabajadorId: u.trabajadorId, pagoRegistradoAt: { gt: u.instante } })), ...NOMINA_CUENTA_EN_SALDO, NOT: { ajusteRedondeo: 0 } },
      select: { trabajadorId: true, ajusteRedondeo: true },
    }),
  ])
  for (const p of [...comisiones, ...nominas]) resultado.set(p.trabajadorId, (resultado.get(p.trabajadorId) ?? 0) + centavos(p.ajusteRedondeo))
  return resultado
}

/** Efectivo entregado de un pago guardado, en centavos: monto − descuento de deudas + ajuste de redondeo. */
export function entregadoPagoCentavos(p: { monto: Prisma.Decimal | number; descuentoDeuda?: Prisma.Decimal | number | null; ajusteRedondeo?: Prisma.Decimal | number | null }): number {
  return centavos(p.monto) - centavos(p.descuentoDeuda) + centavos(p.ajusteRedondeo)
}

/** Redondeo de un trabajador visto desde un día de pagos (para las etiquetas de la fila del cierre). Cifras en pesos. */
export interface RedondeoTrabajadorDia {
  /** Saldo de redondeo vigente (positivo: a favor del trabajador). Es el que aplica al próximo pago. */
  saldoActual: number
  /** Suma de lo realmente entregado en los pagos de ese día y concepto (monto − deudas + ajuste). */
  entregado: number
  /** Último pago de ese día: saldo antes de pagarlo y el que dejó. `null` si ese día no hubo pagos. */
  ultimo: { antes: number; despues: number } | null
}

/**
 * #1029 HU-06: saldo vigente y efecto del redondeo de los pagos de `dia` (inicio de Bogotá) y `concepto` para cada trabajador.
 * El saldo antes/después de un pago se reconstruye hacia atrás desde el saldo vigente, sumando solo los ajustes POSTERIORES a ese
 * pago (pocos y recientes), en vez de recorrer todo el historial. Solo lectura.
 */
export async function leerRedondeoDelDia(
  tx: TxRedondeo,
  trabajadorIds: readonly string[],
  dia: Date,
  concepto: 'REPARTO' | 'PRODUCCION',
): Promise<Map<string, RedondeoTrabajadorDia>> {
  const ids = [...new Set(trabajadorIds)]
  const resultado = new Map<string, RedondeoTrabajadorDia>()
  if (ids.length === 0) return resultado
  const [saldoActual, delDia] = await Promise.all([
    saldosRedondeoCentavos(tx, ids),
    tx.pagoComisionRepartidor.findMany({
      where: { trabajadorId: { in: ids }, fecha: dia, concepto },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, trabajadorId: true, monto: true, descuentoDeuda: true, ajusteRedondeo: true, createdAt: true },
    }),
  ])
  const ultimoPorTrabajador = new Map<string, (typeof delDia)[number]>()
  const entregadoPorTrabajador = new Map<string, number>()
  for (const p of delDia) {
    ultimoPorTrabajador.set(p.trabajadorId, p)
    entregadoPorTrabajador.set(p.trabajadorId, (entregadoPorTrabajador.get(p.trabajadorId) ?? 0) + entregadoPagoCentavos(p))
  }
  const ajustePosterior = await ajustesPosterioresCentavos(tx, [...ultimoPorTrabajador.values()].map((u) => ({ trabajadorId: u.trabajadorId, instante: u.createdAt })))
  for (const id of ids) {
    const actual = saldoActual.get(id) ?? 0
    const u = ultimoPorTrabajador.get(id)
    // saldo = −Σ ajustes ⇒ saldo después de `u` = saldo vigente + ajustes de los pagos (comisión o nómina) que vinieron después.
    const despues = u ? actual + (ajustePosterior.get(id) ?? 0) : 0
    resultado.set(id, {
      saldoActual: actual / 100,
      entregado: (entregadoPorTrabajador.get(id) ?? 0) / 100,
      ultimo: u ? { antes: (despues + centavos(u.ajusteRedondeo)) / 100, despues: despues / 100 } : null,
    })
  }
  return resultado
}

/** #1029 HU-06 parte 2: lo entregado por una nómina pagada y el saldo de redondeo antes y después de pagarla. Cifras en pesos. */
export interface RedondeoNomina {
  entregado: number
  antes: number
  despues: number
}

/** Efectivo (o transferencia) entregado por una nómina pagada: total + ajuste de redondeo, en centavos. */
export function entregadoNominaCentavos(n: { total: Prisma.Decimal | number; ajusteRedondeo?: Prisma.Decimal | number | null }): number {
  return centavos(n.total) + centavos(n.ajusteRedondeo)
}

/**
 * #1029 HU-06 parte 2: para cada nómina PAGADA con el pago registrado por el código nuevo (`pagoRegistradoAt`), lo entregado y el
 * saldo antes/después, reconstruidos desde el saldo vigente como en `leerRedondeoDelDia`. Las anteriores no traen redondeo. Solo lectura.
 */
export async function leerRedondeoNominas(
  tx: TxRedondeo,
  nominas: readonly { id: string; trabajadorId: string; estado: string; total: Prisma.Decimal | number; ajusteRedondeo: Prisma.Decimal | number; pagoRegistradoAt: Date | null }[],
): Promise<Map<string, RedondeoNomina>> {
  const resultado = new Map<string, RedondeoNomina>()
  const pagadas = nominas.filter((n): n is typeof n & { pagoRegistradoAt: Date } => n.estado === 'PAGADA' && n.pagoRegistradoAt !== null)
  if (pagadas.length === 0) return resultado
  const saldos = await saldosRedondeoCentavos(tx, pagadas.map((n) => n.trabajadorId))
  // Una consulta por nómina sería N+1: se agrupan por trabajador y se suman los ajustes posteriores a la MÁS ANTIGUA de cada uno,
  // y luego se descuentan en memoria los que caen entre esa y cada nómina.
  const ids = [...new Set(pagadas.map((n) => n.trabajadorId))]
  const masAntigua = new Map<string, Date>()
  for (const n of pagadas) {
    const a = masAntigua.get(n.trabajadorId)
    if (!a || n.pagoRegistradoAt < a) masAntigua.set(n.trabajadorId, n.pagoRegistradoAt)
  }
  const desde = ids.map((trabajadorId) => ({ trabajadorId, instante: masAntigua.get(trabajadorId) as Date }))
  const [comisiones, nominasPost] = await Promise.all([
    tx.pagoComisionRepartidor.findMany({
      where: { OR: desde.map((u) => ({ trabajadorId: u.trabajadorId, createdAt: { gt: u.instante } })), NOT: { ajusteRedondeo: 0 } },
      select: { trabajadorId: true, ajusteRedondeo: true, createdAt: true },
    }),
    tx.nomina.findMany({
      where: { OR: desde.map((u) => ({ trabajadorId: u.trabajadorId, pagoRegistradoAt: { gt: u.instante } })), ...NOMINA_CUENTA_EN_SALDO, NOT: { ajusteRedondeo: 0 } },
      select: { trabajadorId: true, ajusteRedondeo: true, pagoRegistradoAt: true },
    }),
  ])
  const movimientos = [
    ...comisiones.map((p) => ({ trabajadorId: p.trabajadorId, instante: p.createdAt, ajuste: centavos(p.ajusteRedondeo) })),
    ...nominasPost.map((p) => ({ trabajadorId: p.trabajadorId, instante: p.pagoRegistradoAt as Date, ajuste: centavos(p.ajusteRedondeo) })),
  ]
  for (const n of pagadas) {
    const posterior = movimientos
      .filter((m) => m.trabajadorId === n.trabajadorId && m.instante > n.pagoRegistradoAt)
      .reduce((s, m) => s + m.ajuste, 0)
    const despues = (saldos.get(n.trabajadorId) ?? 0) + posterior
    resultado.set(n.id, { entregado: entregadoNominaCentavos(n) / 100, antes: (despues + centavos(n.ajusteRedondeo)) / 100, despues: despues / 100 })
  }
  return resultado
}
