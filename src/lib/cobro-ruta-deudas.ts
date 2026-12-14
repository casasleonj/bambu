/**
 * #1224: lo que cada cliente de la ruta debía de antes, para que la hoja «Entregar» del repartidor muestre el
 * reparto (del fiado más antiguo al más nuevo) antes de entregar. Es la misma lectura que usan la oficina (#1203) y
 * el servidor al registrar, así que la pantalla anticipa lo que el servidor hará; el servidor reparte de nuevo con
 * la deuda real al guardar (sin señal, al volver la señal).
 *
 * Una lectura por grupo de deuda (#1039: cliente y negocio, o cliente sin negocio), no por pedido: una ruta puede
 * llevar varios pedidos del mismo grupo. El negocio se lee de la base, no del llamador.
 */
import type { DeudaFiado } from './fiados-cobro'
import { claveGrupoDeuda } from './fiados-cobro'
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
  const conCliente = pedidos.filter((p) => !isConsumidorFinalCanonical(p.clienteId))
  if (!conCliente.length) return {}
  const negocios = new Map((await db.pedido.findMany({ where: { id: { in: conCliente.map((p) => p.id) } },
    select: { id: true, negocioId: true } })).map((p) => [p.id, p.negocioId]))
  const grupos = new Map<string, { clienteId: string; negocioId: string | null }>()
  for (const p of conCliente) {
    const negocioId = negocios.get(p.id) ?? null
    grupos.set(claveGrupoDeuda(p.clienteId, negocioId), { clienteId: p.clienteId, negocioId })
  }
  const claves = [...grupos.keys()]
  const porGrupo = new Map<string, DeudaFiado[]>()
  const preps = await Promise.all(claves.map((clave) => {
    const g = grupos.get(clave)!
    return prepararCobroFiado(g.clienteId, db, undefined, { negocioId: g.negocioId })
  }))
  preps.forEach((prep, i) => { if (prep && prep.pedidos.length) porGrupo.set(claves[i], prep.pedidos) })
  const resultado: Record<string, DeudasRuta> = {}
  for (const p of conCliente) {
    const deudas = porGrupo.get(claveGrupoDeuda(p.clienteId, negocios.get(p.id) ?? null))
    if (!deudas) continue
    const partidas = partirDeudasAlrededor(deudas, p)
    if (partidas.anteriores.length || partidas.posteriores.length) resultado[p.id] = partidas
  }
  return resultado
}
