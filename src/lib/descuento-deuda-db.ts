import type { Prisma } from '@prisma/client'
import { dayInBogota } from '@/lib/date-helpers'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { calcularDescuentoPlanDias, type DeudaPlanDias, type ResultadoDescuentoPlanDias } from '@/lib/descuento-deuda-plan-dias'

type Tx = Prisma.TransactionClient

const aCentavos = (v: unknown) => Math.round(Number(v) * 100)

/** Autorización vigente (no revocada) del trabajador, o null. */
export async function autorizacionVigente(tx: Pick<Tx, 'autorizacionDescuentoDeuda'>, trabajadorId: string) {
  return tx.autorizacionDescuentoDeuda.findFirst({
    where: { trabajadorId, revocadaAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true, porcentaje: true, referencia: true, createdAt: true },
  })
}

/** Deudas con plan en días elegibles para el descuento automático. Los fiados trasladados quedan fuera hasta que #865 los active. */
export async function deudasConPlanDias(tx: Pick<Tx, 'deudaTrabajador'>, trabajadorId: string): Promise<DeudaPlanDias[]> {
  const filas = await tx.deudaTrabajador.findMany({
    where: { trabajadorId, montoPendiente: { gt: 0 }, plazoDias: { not: null }, tipo: { not: 'FIADO_NO_COBRADO' }, fiadoTraslado: { is: null } },
    select: { id: true, montoOriginal: true, montoPendiente: true, plazoDias: true, fecha: true, createdAt: true },
  })
  return filas.map((d) => ({
    id: d.id, montoOriginalCentavos: aCentavos(d.montoOriginal), montoPendienteCentavos: aCentavos(d.montoPendiente),
    plazoDias: d.plazoDias as number, diaInicio: dayInBogota(d.fecha), createdAt: d.createdAt,
  }))
}

export interface VistaPreviaDescuento extends ResultadoDescuentoPlanDias {
  autorizacion: { id: string; porcentaje: number; referencia: string } | null
  /** true si el trabajador tiene deuda con plan en días pero no autorización: se paga completo con aviso. */
  sinAutorizacionConDeuda: boolean
  deudasConPlan: number
}

/** Serializa descuentos, nóminas y abonos de las deudas de un trabajador. Llamar dentro de la transacción antes de calcular. */
export function bloquearDeudasTrabajador(tx: Tx, trabajadorId: string): Promise<void> {
  return acquireAdvisoryLockTx(tx, 'DEUDA_TRABAJADOR', trabajadorId)
}

/** Calcula (sin escribir) el descuento de un pago con `brutoCentavos`. Al pagar, bloquear antes con `bloquearDeudasTrabajador`. */
export async function calcularDescuentoDelPago(tx: Pick<Tx, 'autorizacionDescuentoDeuda' | 'deudaTrabajador'>, trabajadorId: string, brutoCentavos: number, hoy: string): Promise<VistaPreviaDescuento> {
  const [autorizacion, deudas] = await Promise.all([autorizacionVigente(tx, trabajadorId), deudasConPlanDias(tx, trabajadorId)])
  const r = calcularDescuentoPlanDias({ brutoCentavos, porcentaje: autorizacion?.porcentaje ?? 0, deudas, hoy })
  return { ...r, autorizacion: autorizacion ? { id: autorizacion.id, porcentaje: autorizacion.porcentaje, referencia: autorizacion.referencia } : null,
    sinAutorizacionConDeuda: !autorizacion && deudas.length > 0, deudasConPlan: deudas.length }
}

/** Materializa las deducciones calculadas: baja cada deuda y deja el rastro (por pago o por nómina). Va en la misma tx que el pago. */
export async function aplicarDeducciones(
  tx: Tx,
  origen: { pagoComisionId: string } | { nominaId: string },
  deducciones: readonly { deudaId: string; montoCentavos: number }[],
): Promise<void> {
  for (const d of deducciones) {
    const monto = d.montoCentavos / 100
    const r = await tx.deudaTrabajador.updateMany({
      where: { id: d.deudaId, montoPendiente: { gte: monto } },
      data: { montoPendiente: { decrement: monto } },
    })
    if (r.count !== 1) throw new Error('DEUDA_SALDO_CAMBIO')
    await tx.deduccionDeuda.create({ data: { ...origen, deudaId: d.deudaId, monto } })
  }
}
