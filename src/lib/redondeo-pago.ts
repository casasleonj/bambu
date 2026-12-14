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

/**
 * Saldo de redondeo del trabajador (positivo: a favor de él). Una sola cuenta por trabajador, sin importar el concepto del pago.
 * Al pagar, leerlo DESPUÉS de `bloquearDeudasTrabajador`: ese candado por trabajador también ordena los pagos que mueven el saldo.
 */
export async function saldoRedondeoTrabajadorCentavos(
  tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>,
  trabajadorId: string,
): Promise<number> {
  const agg = await tx.pagoComisionRepartidor.aggregate({ where: { trabajadorId }, _sum: { ajusteRedondeo: true } })
  return 0 - centavos(agg._sum.ajusteRedondeo) // 0 − x evita un −0 cuando no hay ajustes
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
  tx: Pick<Prisma.TransactionClient, 'pagoComisionRepartidor'>,
  trabajadorIds: readonly string[],
  dia: Date,
  concepto: 'REPARTO' | 'PRODUCCION',
): Promise<Map<string, RedondeoTrabajadorDia>> {
  const ids = [...new Set(trabajadorIds)]
  const resultado = new Map<string, RedondeoTrabajadorDia>()
  if (ids.length === 0) return resultado
  const [saldos, delDia] = await Promise.all([
    tx.pagoComisionRepartidor.groupBy({ by: ['trabajadorId'], where: { trabajadorId: { in: ids } }, _sum: { ajusteRedondeo: true } }),
    tx.pagoComisionRepartidor.findMany({
      where: { trabajadorId: { in: ids }, fecha: dia, concepto },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, trabajadorId: true, monto: true, descuentoDeuda: true, ajusteRedondeo: true, createdAt: true },
    }),
  ])
  const saldoActual = new Map(saldos.map((g) => [g.trabajadorId, 0 - centavos(g._sum.ajusteRedondeo)]))
  const ultimoPorTrabajador = new Map<string, (typeof delDia)[number]>()
  const entregadoPorTrabajador = new Map<string, number>()
  for (const p of delDia) {
    ultimoPorTrabajador.set(p.trabajadorId, p)
    entregadoPorTrabajador.set(p.trabajadorId, (entregadoPorTrabajador.get(p.trabajadorId) ?? 0) + entregadoPagoCentavos(p))
  }
  const ultimos = [...ultimoPorTrabajador.values()]
  const posteriores = ultimos.length === 0 ? [] : await tx.pagoComisionRepartidor.findMany({
    where: { OR: ultimos.map((u) => ({ trabajadorId: u.trabajadorId, createdAt: { gt: u.createdAt } })), NOT: { ajusteRedondeo: 0 } },
    select: { trabajadorId: true, ajusteRedondeo: true },
  })
  const ajustePosterior = new Map<string, number>()
  for (const p of posteriores) ajustePosterior.set(p.trabajadorId, (ajustePosterior.get(p.trabajadorId) ?? 0) + centavos(p.ajusteRedondeo))
  for (const id of ids) {
    const actual = saldoActual.get(id) ?? 0
    const u = ultimoPorTrabajador.get(id)
    // saldo = −Σ ajustes ⇒ saldo después de `u` = saldo vigente + ajustes de los pagos que vinieron después.
    const despues = u ? actual + (ajustePosterior.get(id) ?? 0) : 0
    resultado.set(id, {
      saldoActual: actual / 100,
      entregado: (entregadoPorTrabajador.get(id) ?? 0) / 100,
      ultimo: u ? { antes: (despues + centavos(u.ajusteRedondeo)) / 100, despues: despues / 100 } : null,
    })
  }
  return resultado
}
