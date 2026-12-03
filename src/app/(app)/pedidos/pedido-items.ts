import { getProductoIconConfig } from '@/lib/producto-iconos'
import type { Pedido } from './pedidos-client/types'

/**
 * Items de un pedido, con fallback a las columnas legacy per-producto.
 * Compartido por `pedido-table.tsx` (V1) y el Pedido Hub (V2).
 *
 * #1147: `cantEntrega` viaja opcional. La lista de pedidos mostraba solo lo pedido,
 * así que un pedido de 30 pacas con 20 entregadas se veía idéntico a uno completo y
 * su estado decía «Pendiente» como si no hubiera salido nada. Es opcional para no
 * obligar a los consumidores que solo resumen cantidades (Hub, repartidor).
 */
export function getItemsFromPedido(pedido: Pedido): Array<{ producto: string; cantPedido: number; cantRegaloPedido?: number; cantEntrega?: number }> {
  if (pedido.items && pedido.items.length > 0) {
    return pedido.items.filter((i) => i.cantPedido + (i.cantRegaloPedido ?? 0) > 0).map((i) => ({ producto: i.producto, cantPedido: i.cantPedido,
      ...((i.cantRegaloPedido ?? 0) > 0 ? { cantRegaloPedido: i.cantRegaloPedido } : {}),
      cantEntrega: i.cantEntrega ?? 0,
    }))
  }
  const legacy: Array<{ producto: string; cantPedido: number }> = []
  if (pedido.cPacaAguaPed > 0) legacy.push({ producto: 'PACA_AGUA', cantPedido: pedido.cPacaAguaPed })
  if (pedido.cPacaHieloPed > 0) legacy.push({ producto: 'PACA_HIELO', cantPedido: pedido.cPacaHieloPed })
  const botellonTotal = (pedido.cBotellonFabPed || 0) + (pedido.cBotellonDomPed || 0)
  if (botellonTotal > 0) legacy.push({ producto: 'BOTELLON', cantPedido: botellonTotal })
  if (pedido.cBolsaAguaPed > 0) legacy.push({ producto: 'BOLSA_AGUA', cantPedido: pedido.cBolsaAguaPed })
  if (pedido.cBolsaHieloPed > 0) legacy.push({ producto: 'BOLSA_HIELO', cantPedido: pedido.cBolsaHieloPed })
  return legacy
}

/** "20 Paca de agua, 5 Paca de hielo" — resumen corto para la lista. */
export function pedidoItemsResumen(pedido: Pedido): string {
  const items = getItemsFromPedido(pedido)
  if (items.length === 0) return 'Sin productos'
  return items.map((i) => `${i.cantPedido + (i.cantRegaloPedido ?? 0)} ${getProductoIconConfig(i.producto).label ?? i.producto}${i.cantRegaloPedido ? ` (${i.cantPedido} con precio + ${i.cantRegaloPedido} de regalo)` : ''}`).join(', ')
}

/**
 * #1147 — ¿cuánto de este pedido salió realmente del almacén?
 *
 * La lista mostraba solo la cantidad pedida, así que un pedido de 30 pacas con 20
 * entregadas se veía idéntico a uno completo, y su estado decía «Pendiente» como si
 * no hubiera salido nada. Dos afirmaciones falsas en la misma fila.
 *
 * Entregar cero NO es «parcial»: es pendiente. Son tres estados, no dos.
 * `cantEntrega` puede faltar en pedidos legacy o en consumidores que no lo piden;
 * en ese caso se devuelve `completo` para no inventar un parcial que no consta.
 */
export type EstadoEntregaItem = 'completo' | 'parcial' | 'pendiente' | 'desconocido'

export function estadoEntregaItems(
  items: Array<{ cantPedido: number; cantRegaloPedido?: number; cantEntrega?: number }>,
): EstadoEntregaItem {
  if (items.length === 0) return 'desconocido'
  if (items.some((i) => i.cantEntrega === undefined)) return 'desconocido'
  let entregado = 0
  let pedido = 0
  for (const i of items) {
    pedido += i.cantPedido + (i.cantRegaloPedido ?? 0)
    entregado += i.cantEntrega ?? 0
  }
  if (entregado <= 0 && pedido > 0) return 'pendiente'
  return entregado >= pedido ? 'completo' : 'parcial'
}

/** Cantidades de un item ya contando regalos. */
export function cantidadesItem(item: { cantPedido: number; cantRegaloPedido?: number; cantEntrega?: number }) {
  return {
    pedido: item.cantPedido + (item.cantRegaloPedido ?? 0),
    entregado: item.cantEntrega ?? 0,
  }
}
