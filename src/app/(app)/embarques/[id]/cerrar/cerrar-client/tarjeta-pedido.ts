import type { Pedido, CuadrePedido } from './types'
import { estadoEntregaVisible, lineasEntrega, comandoEntregaCierre, type ResumenDinero } from './cierre-logic'
import { calcularEstadoPagoVisual } from '@/modules/pedidos/presentation/visual-states'
import { agruparPedidosVisuales } from '@/lib/barrios/agrupacion-embarque'
import type { GrupoBarrio } from '@/lib/barrios/grupo-barrio'

/** Tolerancia visual de un centavo, sin modificar el saldo persistido. */
export const saldoCubiertoVisual = (saldo:number)=>Math.round(saldo*100)<=1

/** Presentation only: do not write estadoPago/estadoEntrega or infer a credit from a draft. */
export function estadosTarjeta(pedido: Pedido, cuadre: CuadrePedido, dinero: ResumenDinero, repartoVerificado = true) {
  const lineas = lineasEntrega(pedido, cuadre.productosEntregados)
  const entrega = estadoEntregaVisible(pedido, lineas)
  const huboEntrega = entrega !== 'NO_ENTREGADO'
  const cobroNoAplicable = dinero.cobrarAhora > 0 && comandoEntregaCierre(pedido,lineas).estado === 'NO_ENTREGADO'
  const saldoVisual = cobroNoAplicable ? dinero.saldoPrevio : saldoCubiertoVisual(dinero.queda) ? 0 : dinero.queda
  const cambioEntrega = lineas.some(l => l.ahora > 0)
  const cambio = cambioEntrega || dinero.cobrarAhora > 0 || Boolean(cuadre.nuevoEmbarqueId || cuadre.decisionPendiente)
  // An existing historical report/discrepancy cannot become confirmed merely by
  // completing a draft. Missing payment history is not evidence of confirmation.
  const reportado = pedido.pagos?.some(p => p.confirmacion === 'REPORTADO') ?? false
  const discrepante = pedido.pagos?.some(p => p.confirmacion === 'DISCREPANTE') ?? false
  const estadoGuardado = pedido.estadoEntrega ?? 'PENDIENTE'
  const pagoCanonico = calcularEstadoPagoVisual({
    estadoPago: cambio ? '' : pedido.estadoPago ?? '',
    estadoEntrega: cambio ? (huboEntrega ? 'PARCIAL' : 'PENDIENTE') : estadoGuardado,
    total: dinero.valorPedido, saldo: saldoVisual,
    totalPagado: Math.max(0, dinero.valorPedido - saldoVisual),
    pagoReportado: reportado || dinero.digitalPorVerificar > 0,
    pagoDiscrepante: discrepante,
  })
  const parcial = saldoVisual > 0 && dinero.valorPedido - saldoVisual > 0
  const fiadoVerificado = !cambio && pagoCanonico.key === 'FIADO' && !pedido.fiadosConsultaError && (pedido.fiadoVigente ?? 0)>0
  const pago: {texto:string;color:'gray'|'green'|'red'|'amber'} = cobroNoAplicable ? {texto:'Cobro no aplicable',color:'amber'} :
    dinero.excede ? {texto:'Revisar cobro',color:'amber'} :
    dinero.cobrarAhora > 0 && !repartoVerificado ? {texto:'Cobro por verificar',color:'amber'} :
    pagoCanonico.key === 'ANULADO' ? {texto:'Anulado', color:'gray'} :
    fiadoVerificado ? {texto: discrepante ? 'Fiado · pago discrepante' : reportado ? 'Fiado · pago por verificar' : 'Fiado',color:'red'} :
    discrepante ? {texto:'Pago discrepante', color:'red'} :
    reportado || dinero.digitalPorVerificar > 0 ? {texto: parcial ? 'Pago parcial · por verificar' : 'Pago por verificar', color:'amber'} :
    dinero.valorPedido === 0 ? {texto:'Sin cobro',color:'gray'} :
    pagoCanonico.key === 'PAGADO' && saldoVisual === 0 ? {texto: huboEntrega ? (dinero.cobrarAhora > 0 ? 'Pago completo' : 'Pago registrado') : 'Pago adelantado', color:'green'} :
    parcial ? {texto:'Pago parcial', color:'amber'} :
    {texto:'Sin pago registrado', color:'gray'}
  return {entrega, pago, cambio, cobroNoAplicable}
}

/** Visual grouping only; keep first appearance and original order inside each group. */
export function agruparPedidosCierre<T extends {barrioCli?: string | null; grupoBarrio?: GrupoBarrio}>(pedidos: readonly T[]) {
  return agruparPedidosVisuales(pedidos, pedido => {
    // Las lecturas actuales comparten identidad canónica con el detalle.
    // Los borradores antiguos conservan su agrupación visual original.
    if (pedido.grupoBarrio) return pedido.grupoBarrio
    const barrio = pedido.barrioCli?.trim().replace(/\s+/g,' ') ?? ''
    return { clave: barrio ? 'barrio:'+barrio.toLocaleLowerCase('es-CO') : 'sin-barrio', etiqueta: barrio || 'Sin barrio' }
  })
}
