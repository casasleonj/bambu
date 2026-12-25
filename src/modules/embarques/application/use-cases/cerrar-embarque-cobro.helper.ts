import { acquireAdvisoryLockTx, type TransactionClient } from '@/lib/locks'
import { repartoEnRutaActivo } from '@/lib/cobro-ruta-deudas'
import { listarPedidosCobro } from '@/lib/cobro-entrega-fifo'
import { isConsumidorFinalCanonical } from '@/lib/cliente-canonical'
import type { CerrarEmbarqueInput } from '../dto'
import type { CobroCierreContexto } from '../../domain/services/procesar-pedido.service'

/**
 * #1224: con reparto activo, el cobro registrado al cerrar el embarque paga primero el fiado más antiguo del cliente
 * y cada abono queda a nombre del repartidor y del embarque (como en su hoja «Entregar»).
 *
 * Toma la CARTERA de cada cliente que paga en este cierre, en orden estable, ANTES que cualquier PEDIDO: es el orden
 * de «Cobrar fiado» y de la entrega, así ningún camino espera al otro en sentido contrario. La venta sin cliente no
 * reparte entre deudas, así que no se bloquea.
 *
 * Devuelve el contexto para `ProcesarPedidoService` o `undefined` si el reparto está apagado (cierre de siempre).
 */
export async function prepararCobroCierre(
  client: TransactionClient,
  input: CerrarEmbarqueInput,
  trabajadorId: string | null | undefined,
): Promise<CobroCierreContexto | undefined> {
  if (!repartoEnRutaActivo()) return undefined
  const conCobro = input.pedidos.filter((c) => c.pagos.some((p) => p.monto > 0)).map((c) => c.pedidoId)
  let clientes: string[] = []
  const titularesPorPedido = new Map<string, string>()
  if (conCobro.length) {
    const filas = await client.pedido.findMany({ where: { id: { in: conCobro } }, select: { id: true, clienteId: true } })
    for (const fila of filas) titularesPorPedido.set(fila.id, fila.clienteId)
    clientes = [...new Set(filas.map((f) => f.clienteId))].filter((c) => !isConsumidorFinalCanonical(c)).sort()
    for (const clienteId of clientes) await acquireAdvisoryLockTx(client, 'CARTERA', clienteId)
  }
  return { embarqueId: input.id, recibidoPorId: trabajadorId ?? null, pedidosBloqueados: new Set(await listarPedidosCobro(client, clientes)), titularesPorPedido }
}
