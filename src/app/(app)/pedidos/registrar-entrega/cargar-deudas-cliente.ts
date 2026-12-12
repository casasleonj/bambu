// #1203: otras deudas del cliente para mostrar cómo se reparte el dinero de la entrega.
// El servidor vuelve a leer todo bajo candado al guardar; esto solo informa a la oficina.
import type { DeudasCliente } from './logica'

export async function cargarDeudasCliente(clienteId: string, pedidoId: string): Promise<DeudasCliente> {
  const q = new URLSearchParams({ clienteId, entregaPedidoId: pedidoId })
  const res = await fetch(`/api/pedidos/pagar-fiado?${q}`, { cache: 'no-store', signal: AbortSignal.timeout(30000) })
  const data = (await res.json().catch(() => null)) as { preparacionEntrega?: { activo?: boolean } & DeudasCliente; error?: { message?: string } } | null
  if (!res.ok || !data?.preparacionEntrega) throw new Error(data?.error?.message || 'No se pudieron consultar las deudas del cliente.')
  const p = data.preparacionEntrega
  // Apagado en el servidor: sin reparto, como antes.
  if (p.activo === false) return { anteriores: [], posteriores: [] }
  return { anteriores: p.anteriores ?? [], posteriores: p.posteriores ?? [] }
}
