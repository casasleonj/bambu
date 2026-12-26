import type { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import type { Embarque } from '../../domain/entities/Embarque'
import type { SalidasMisionService } from '../../domain/services/salidas-mision.service'
import type { CobroCierreContexto, PedidoRawInput } from '../../domain/services/procesar-pedido.service'
import { prepararAumentoCompromiso, exigirCompromisoFisico } from '../../domain/services/compromiso-fisico.service'
import type { CerrarEmbarqueInput } from '../dto'

/** #452: CARTERA previamente adquirida → PEDIDO(s) → CARGA(s) ordenados.
 * La cobertura se vuelve a leer bajo candados; no adquirir PEDIDO nuevos luego. */
export async function bloquearContextoCierre(
  client: Prisma.TransactionClient,
  input: CerrarEmbarqueInput,
  embarque: Embarque,
  salidas: Pick<SalidasMisionService, 'bloquearPedidos'>,
  cobro: CobroCierreContexto | null | undefined,
  releer: () => Promise<Embarque | null>,
): Promise<{ actual: Embarque; pedidosBloqueados: Set<string> }> {
  const pedidosBloqueados = await salidas.bloquearPedidos(client, input.id, cobro?.pedidosBloqueados)
  if (cobro) cobro.pedidosBloqueados = pedidosBloqueados
  const destinos = input.pedidos.flatMap(p => p.entregado === 'NO_ENTREGADO' && p.nuevoEmbarqueId ? [p.nuevoEmbarqueId] : [])
  if (destinos.includes(input.id))
    throw new Error('EMBARQUE_DESTINO_NO_DISPONIBLE: No se puede reasignar al embarque que estás cerrando.')
  for (const id of [...new Set([input.id, ...destinos])].sort()) await acquireAdvisoryLockTx(client, 'EMBARQUE_CARGA', id)
  const actual = await releer()
  if (!actual) throw new Error('EMBARQUE_NOT_FOUND')
  if (actual.estado.value !== embarque.estado.value || actual.trabajadorId !== embarque.trabajadorId)
    throw new Error('EMBARQUE_CAMBIO_DURANTE_CIERRE: El embarque cambió mientras conciliabas. Actualiza la pantalla.')
  return { actual, pedidosBloqueados }
}

export function revalidarCoberturaBloqueada(
  pedidos: readonly PedidoRawInput[],
  bloqueados: ReadonlySet<string>,
  cobro: CobroCierreContexto | null | undefined,
): void {
  if (pedidos.some(p => !bloqueados.has(p.id)))
    throw new Error('EMBARQUE_CAMBIO_DURANTE_CIERRE: Cambiaron los pedidos del embarque. Actualiza la pantalla antes de cerrar.')
  if (cobro && pedidos.some(p => cobro.titularesPorPedido.has(p.id) && cobro.titularesPorPedido.get(p.id) !== p.clienteId))
    throw new Error('COBRO_CAMBIO_CONCURRENTE: Cambió el titular de un pedido. Revisa la conciliación antes de cerrar.')
}

/** Mantiene la verificación física alrededor de la delegación de UN pedido. */
export async function prepararDestinoCierre(client: Prisma.TransactionClient, cuadre: CerrarEmbarqueInput['pedidos'][number]) {
  const id = cuadre.entregado === 'NO_ENTREGADO' ? cuadre.nuevoEmbarqueId : undefined
  if (!id) return null
  if (!await client.embarque.findUnique({ where: { id }, select: { id: true } }))
    throw new Error('EMBARQUE_DESTINO_NOT_FOUND: El embarque destino no existe.')
  return { id, ...await prepararAumentoCompromiso(client, id) }
}
export async function verificarDestinoCierre(client: Prisma.TransactionClient, destino: Awaited<ReturnType<typeof prepararDestinoCierre>>) {
  if (destino) await exigirCompromisoFisico(client, destino.id, destino.estado, destino.antes)
}
