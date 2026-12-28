import { Prisma } from '@prisma/client'
import { filtroPagosCapturadosMision } from '@/lib/pagos-captura-mision'
import { resumirGastosPorMedio } from '@/lib/gastos-medios'
import { Money } from '@/shared/domain/value-objects'
import { diferenciaCaja } from '@/lib/embarque-caja-diferencia'
import type { CierreEmbarqueService } from '../../domain/services/cierre-embarque.service'

type PagoRow = { metodo: string; monto: number | { toNumber: () => number }; confirmacion?: string }
export type PagoMision = { metodo: string; monto: number; confirmacion?: string }
export interface PagoMetodoCierre {
  metodo: string; total: number; confirmado: number; reportado: number; discrepante: number; sinEstado: number
}

/** Misma escala Decimal(10,2) de la persistencia, por movimiento, no por suma de floats. */
export function sumarMontosCierre(montos: number[]): number {
  return montos.reduce((s, monto) => s.plus(new Prisma.Decimal(monto).toDecimalPlaces(2)), new Prisma.Decimal(0)).toNumber()
}

export function desglosarPagosMision(pagos: PagoMision[]): PagoMetodoCierre[] {
  const porMetodo = new Map<string, PagoMetodoCierre>()
  for (const pago of pagos) {
    const fila = porMetodo.get(pago.metodo) ?? { metodo:pago.metodo, total:0, confirmado:0, reportado:0, discrepante:0, sinEstado:0 }
    const monto = Money.fromDecimal(pago.monto).cents
    fila.total += monto
    const estado = pago.confirmacion === 'CONFIRMADO' ? 'confirmado' : pago.confirmacion === 'REPORTADO' ? 'reportado' : pago.confirmacion === 'DISCREPANTE' ? 'discrepante' : 'sinEstado'
    fila[estado] += monto
    porMetodo.set(pago.metodo, fila)
  }
  return [...porMetodo.values()].map(fila => ({ metodo:fila.metodo, total:fila.total/100, confirmado:fila.confirmado/100, reportado:fila.reportado/100, discrepante:fila.discrepante/100, sinEstado:fila.sinEstado/100 }))
}

type FindMany = {
  findMany: (args: {
    where: Record<string, unknown>
    select: Record<string, boolean>
  }) => Promise<unknown[]>
}

type TxOrPrisma = {
  pago: FindMany
  /** #1224: sobrantes del cobro en ruta acreditados como saldo a favor. */
  ingresoSaldoFavor: FindMany
}

/**
 * ADR-PAGO-EMBARQUE-CAPTURA-001 §5: "cobrado en la misión" del embarque `E` =
 * efecto neto de los `Pago` **capturados** en `E` (`Pago.embarqueId = E`).
 *
 *  - Lectura viva (dentro de la tx del cierre) → ve los `Pago` recién creados
 *    en este cierre (cuadre + ventas libres) y los previos de esta misión
 *    (entregas parciales, venta libre en ruta).
 *  - **A1 (regla de efecto monetario neto):** se excluyen los `Pago` de pedidos
 *    `ANULADO`/`CANCELADO` — el dinero se devolvió, efecto neto sobre la caja de
 *    la misión = $0. (No hay anulación parcial de pedidos, así que excluir por
 *    estado es exacto.)
 *  - `embarqueOrigenId` **ya NO participa** — una sola fuente de verdad.
 *  - #1224: más los `IngresoSaldoFavor` capturados en `E` (sobrante de un cobro en ruta que el repartidor recibió).
 */
export async function coleccionarPagosDeMision(
  client: TxOrPrisma,
  embarqueId: string,
): Promise<PagoMision[]> {
  const rows = await client.pago.findMany({
    where: filtroPagosCapturadosMision(embarqueId),
    select: { metodo: true, monto: true, confirmacion: true },
  })
  // #1224: lo que sobró de un cobro en ruta quedó como saldo a favor del cliente, pero el repartidor sí recibió ese
  // dinero en esta misión: entra en su caja igual que un Pago (sin esto el cuadre mostraría un faltante falso).
  const sobrantes = await client.ingresoSaldoFavor.findMany({
    where: { embarqueId },
    select: { metodo: true, monto: true },
  })
  return ([...rows, ...sobrantes] as PagoRow[]).map((pg) => ({
    metodo: pg.metodo,
    confirmacion: pg.confirmacion,
    monto: typeof pg.monto === 'number' ? pg.monto : pg.monto.toNumber(),
  }))
}

/**
 * Calcula el resumen final de caja usando CierreEmbarqueService.calcularCaja.
 */
export function calcularCajaFinal(
  cierreService: CierreEmbarqueService,
  baseDinero: number,
  pagos: PagoMision[],
  gastosTotal: number,
  dineroEntregado: number,
) {
  const cajaCalc = cierreService.calcularCaja(pagos, baseDinero, gastosTotal)
  return {
    efectivoEsperado: cajaCalc.efectivoEsperado,
    efectivoReal: cajaCalc.efectivoReal,
    diferencia: cajaCalc.diferencia,
    otrosPagos: cajaCalc.otrosPagos,
    dineroEntregadoReportado: sumarMontosCierre([dineroEntregado]),
    sobranteFaltante: diferenciaCaja(sumarMontosCierre([dineroEntregado]), cajaCalc.efectivoReal),
    base: baseDinero,
    gastos: gastosTotal,
    pagosPorMetodo: desglosarPagosMision(pagos),
  }
}

/** #1224: ver `cerrar-embarque-cobro.helper`. */
export { prepararCobroCierre } from './cerrar-embarque-cobro.helper'

/** #1332: leer gastos persistidos de la misión (anteriores + nuevos de la TX)
 * una sola vez. No se reinsertan los previos; #755 conserva medios pendientes. */
export async function reunirCajaCierre(client: Prisma.TransactionClient, embarqueId: string, servicio: CierreEmbarqueService, base: number, entregado: number) {
  const pagosColeccionados = await coleccionarPagosDeMision(client, embarqueId)
  const gastosPersistidos = await client.gasto.findMany({
    where: { embarqueId, anuladoAt: null }, select: { categoria: true, monto: true, metodoPago: true },
  })
  const gastosResumen = resumirGastosPorMedio(gastosPersistidos)
  return {
    pagosColeccionados, gastosPersistidos,
    caja: { ...calcularCajaFinal(servicio, base, pagosColeccionados, gastosResumen.gastosCajaCalculados, entregado), gastosResumen },
  }
}
