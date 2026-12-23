import { valorEntregadoPedidoCentavos, type PedidoParaValorEntregado } from './valor-entregado-pedido'
/** #511/#513: magnitudes compartidas por servidor e interfaz, en centavos. */
const centavos = (monto: number) => Math.round(monto * 100)

export function calcularNetoCierre(d: {
  baseDia: number; cobroVentasHoy: number; cobroCartera: number;
  totalGastos: number; comisiones: number; salarios: number;
}): number {
  return (centavos(d.baseDia) + centavos(d.cobroVentasHoy) + centavos(d.cobroCartera)
    - centavos(d.totalGastos) - centavos(d.comisiones) - centavos(d.salarios)) / 100
}

/**
 * #601: el efectivo que debe haber en la caja física al terminar el día. Solo cuenta billetes y
 * monedas: los pagos por Nequi, transferencia, Daviplata o bono NO están en la caja (por eso el
 * conteo del efectivo se compara contra este valor y no contra `calcularNetoCierre`).
 * #755: excluir los gastos digitales declarados. El subtotal histórico sin desglose
 * conserva compatibilidad; no implica que el medio del registro haya sido verificado.
 */
export function calcularEfectivoEsperado(d: {
  baseDia: number; efectivoPagos: number; cobroCarteraEfectivo: number;
  totalGastos: number; gastosCajaCalculados?: number; comisiones: number; salariosEfectivo: number;
  /** #570: abonos de deudas de trabajadores recibidos en efectivo ese día (entran a la caja física). */
  abonosDeudaEfectivo?: number;
}): number {
  return (centavos(d.baseDia) + centavos(d.efectivoPagos) + centavos(d.cobroCarteraEfectivo) + centavos(d.abonosDeudaEfectivo ?? 0)
    - centavos(d.gastosCajaCalculados ?? d.totalGastos) - centavos(d.comisiones) - centavos(d.salariosEfectivo)) / 100
}

export function resumirVentasCierre(
  pedidos: ReadonlyArray<Omit<PedidoParaValorEntregado, 'estadoEntrega'> & { estadoEntrega?: string }>,
  notas: ReadonlyArray<{ monto: unknown; pedido: { fecha: Date } }>,
  inicio: Date,
) {
  // #656: el original comercial se conserva aparte. La venta no incluye lo que falta entregar.
  // La forma antigua sin estado solo se conserva para callers anteriores del helper puro.
  const valorComercialPedidosDelDia = pedidos.reduce((s, p) => s + centavos(Number(p.total)), 0) / 100
  const ventasDePedidosDelDia = pedidos.reduce((s, p) => s + (p.estadoEntrega === undefined
    ? centavos(Number(p.total)) : valorEntregadoPedidoCentavos({ ...p, estadoEntrega: p.estadoEntrega })), 0) / 100
  const totalNotasCredito = notas.reduce((s, n) => s + centavos(Number(n.monto)), 0) / 100
  const notasCreditoVentasAnteriores = notas.filter(n => n.pedido.fecha < inicio)
    .reduce((s, n) => s + centavos(Number(n.monto)), 0) / 100
  return {
    valorComercialPedidosDelDia, ventasDePedidosDelDia, totalNotasCredito, notasCreditoVentasAnteriores,
    notasCreditoSinAjusteVentas: (centavos(totalNotasCredito) - centavos(notasCreditoVentasAnteriores)) / 100,
    totalVentas: (centavos(ventasDePedidosDelDia) - centavos(notasCreditoVentasAnteriores)) / 100,
  }
}

/**
 * #885 / #1029 HU-01 · «Entregado hoy» (decisión del PO, 14-dic: «Lo entregado ese día»).
 * Base: valor de lo que SALIÓ en el día (misma valoración que el Dashboard, #883), sea cual sea
 * el día en que se creó el pedido. Se separa por origen del pedido solo para explicarlo.
 * Notas de crédito: se restan únicamente las que corrigen una entrega de un día anterior
 * (ese día ya se cerró y no se reabre). Una nota de algo que salió hoy ya bajó lo entregado
 * (el pedido anulado no suma) y una de algo que nunca salió no tiene nada que corregir.
 * Las notas de reducción comercial solo reducen unidades que no han salido (#451): no se restan.
 */
export function resumirEntregadoCierre(d: {
  porPedidoCentavos: ReadonlyMap<string, number>
  /** Pedidos creados en la fecha del cierre. */
  pedidosDelDia: ReadonlySet<string>
  notas: ReadonlyArray<{ pedidoId: string; monto: unknown; reduccionComercial: boolean }>
  /** Pedidos con alguna entrega anterior al inicio del día. */
  pedidosEntregadosAntes: ReadonlySet<string>
}) {
  let delDia = 0
  let anteriores = 0
  for (const [id, cents] of d.porPedidoCentavos) {
    if (d.pedidosDelDia.has(id)) delDia += cents
    else anteriores += cents
  }
  let totalNC = 0
  let ncRestadas = 0
  for (const n of d.notas) {
    const cents = centavos(Number(n.monto))
    totalNC += cents
    if (!n.reduccionComercial && d.pedidosEntregadosAntes.has(n.pedidoId)) ncRestadas += cents
  }
  return {
    entregadoPedidosDelDia: delDia / 100,
    entregadoPedidosAnteriores: anteriores / 100,
    totalNotasCredito: totalNC / 100,
    notasCreditoEntregasAnteriores: ncRestadas / 100,
    notasCreditoSinAjusteVentas: (totalNC - ncRestadas) / 100,
    totalVentas: (delDia + anteriores - ncRestadas) / 100,
  }
}

/**
 * #1029 HU-04 (maquetas aprobadas por el PO el 15-dic): «Entregado hoy por tipo de venta».
 * Agrupa lo que SALIÓ en el día (`porPedidoCentavos`, la misma base de «Entregado hoy») por el
 * origen del pedido, aunque el pedido se haya creado otro día. Antes se contaban los pedidos
 * creados ese día y la suma no coincidía con «Entregado hoy».
 */
export function entregadoPorOrigen(
  porPedidoCentavos: ReadonlyMap<string, number>,
  origenPorPedido: ReadonlyMap<string, string>,
): Array<{ origen: string; total: number; count: number }> {
  const filas = new Map<string, { centavos: number; count: number }>()
  for (const [id, cents] of porPedidoCentavos) {
    if (cents === 0) continue
    const origen = origenPorPedido.get(id) ?? 'SIN_ORIGEN'
    const fila = filas.get(origen) ?? { centavos: 0, count: 0 }
    fila.centavos += cents
    fila.count++
    filas.set(origen, fila)
  }
  return [...filas.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([origen, f]) => ({ origen, total: f.centavos / 100, count: f.count }))
}

/** #1029 HU-04: suma por tipo de venta menos las correcciones de entregas anteriores, contra «Entregado hoy». */
export function cuadrePorOrigen(
  filas: ReadonlyArray<{ total: number }>,
  notasCreditoEntregasAnteriores: number,
  totalVentas: number,
): { suma: number; diferencia: number } {
  const suma = filas.reduce((s, f) => s + centavos(f.total), 0) - centavos(notasCreditoEntregasAnteriores)
  return { suma: suma / 100, diferencia: (suma - centavos(totalVentas)) / 100 }
}
