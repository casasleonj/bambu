/**
 * #1224: lo que cada cliente de la ruta debía de antes, para que la hoja «Entregar» del repartidor muestre el
 * reparto (del fiado más antiguo al más nuevo) antes de entregar. Es la misma lectura que usan la oficina (#1203) y
 * el servidor al registrar, así que la pantalla anticipa lo que el servidor hará; el servidor reparte de nuevo con
 * la deuda real al guardar (sin señal, al volver la señal).
 *
 * Una lectura por cliente (no por pedido): una ruta puede llevar varios pedidos del mismo cliente.
 */
import type { DeudaFiado } from './fiados-cobro'
import type { DeudasRuta } from './cobro-entrega'
import { prepararCobroFiado, partirDeudasAlrededor } from './fiados-cobro-server'
import { cobroEntregaFifoActivo, cobroRutaFifoActivo } from './cobro-entrega-fifo-flag'
import { isConsumidorFinalCanonical } from './cliente-canonical'
import { prisma } from './prisma'

export type { DeudasRuta }

/** El reparto en ruta está activo solo si lo están las dos banderas (el servidor usa la de la oficina para leer). */
export const repartoEnRutaActivo = (): boolean => cobroRutaFifoActivo() && cobroEntregaFifoActivo()

export async function leerDeudasRuta(
  pedidos: Array<{ id: string; clienteId: string; fecha: Date; numero: number }>,
  db: Parameters<typeof prepararCobroFiado>[1] = prisma,
): Promise<Record<string, DeudasRuta>> {
  if (!repartoEnRutaActivo()) return {}
  const clientes = [...new Set(pedidos.map((p) => p.clienteId).filter((c) => !isConsumidorFinalCanonical(c)))]
  const porCliente = new Map<string, DeudaFiado[]>()
  const preps = await Promise.all(clientes.map((clienteId) => prepararCobroFiado(clienteId, db)))
  preps.forEach((prep, i) => { if (prep && prep.pedidos.length) porCliente.set(clientes[i], prep.pedidos) })
  const resultado: Record<string, DeudasRuta> = {}
  for (const p of pedidos) {
    const deudas = porCliente.get(p.clienteId)
    if (!deudas) continue
    const partidas = partirDeudasAlrededor(deudas, p)
    if (partidas.anteriores.length || partidas.posteriores.length) resultado[p.id] = partidas
  }
  return resultado
}
