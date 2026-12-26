import { createHash } from 'node:crypto'
import type { CierreResultadoDTO } from '../dto'
import type { PagoMision } from './cerrar-embarque-caja.helper'
import type { PedidoRawInput } from '../../domain/services/procesar-pedido.service'

// No incluye IDs ni timestamps creados durante dry-run, que se revierten.
const ordenar = (filas: unknown[]) => filas.map(f => JSON.stringify(f)).sort()
const n = (v: unknown) => Number(v ?? 0)

/** Huella de hechos relevantes, no una autorización. Se comprueba dentro de la TX real. */
export function revisionDelCuadre(
  resultado: CierreResultadoDTO,
  pagos: PagoMision[],
  gastos: Array<{ categoria: string; metodoPago: string | null; monto: unknown }>,
  pedidos: PedidoRawInput[],
) {
  const { pagosPorMetodo, ...caja } = resultado.caja
  const com = resultado.comisionDetalle
  const datos = {
    embarque: resultado.embarqueId,
    caja,
    porMetodo: ordenar((pagosPorMetodo ?? []).map(p => [p.metodo,p.total,p.confirmado,p.reportado,p.discrepante,p.sinEstado])),
    pagos: ordenar(pagos.map(p=>[p.metodo,p.monto,p.confirmacion ?? null])),
    gastos: ordenar(gastos.map(g=>[g.categoria,g.metodoPago,n(g.monto)])),
    productos: ordenar((resultado.productosConciliados ?? []).map(p=>[p.producto,p.cargadas,p.entregadas,p.devueltas,p.cambios,p.rotas,p.promociones,p.discrepancia])),
    discrepancia: resultado.discrepanciaTotal,
    casos: ordenar(resultado.responsibilityCases.map(c=>[c.tipo,c.montoEstimado])),
    pedidos: ordenar(pedidos.map(p=>[
      p.id,p.estadoEntrega,p.estado,p.clienteId,p.negocioId,p.embarqueId,n(p.total),n(p.totalPagado),
      [p.cPacaAguaPed,p.cPacaHieloPed,p.cBotellonFabPed,p.cBotellonDomPed,p.cBolsaAguaPed,p.cBolsaHieloPed],
      [p.cPacaAguaEnt,p.cPacaHieloEnt,p.cBotellonFabEnt,p.cBotellonDomEnt,p.cBolsaAguaEnt,p.cBolsaHieloEnt],
      [p.precioPacaAgua,p.precioPacaHielo,p.precioBotellonFab,p.precioBotellonDom,p.precioBolsaAgua,p.precioBolsaHielo].map(String),
      ordenar(p.items.map(i=>[i.producto,i.cantRegaloPedido ?? 0,i.cantRegaloEntrega ?? 0])),
    ])),
    estadosFinales: ordenar(resultado.pedidosActualizados.map(p=>[p.id,p.estado])),
    ventasLibres: resultado.ventasLibresCreadas,
    ventas: resultado.totalVentas,
    comision: com ? [com.total,com.entregasAgua,com.entregasHielo,com.entregasBotellon,com.tarifas,ordenar(com.revisiones.map(r=>r.motivo))] : resultado.comision,
    senales: ordenar((resultado.senales ?? []).map(s=>[s.codigo,s.mensaje])),
  }
  return createHash('sha256').update(JSON.stringify(datos)).digest('hex')
}
