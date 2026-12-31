import { EvidenciaEntregaMisionError, MENSAJE_ENTREGA_MISION_SIN_EVIDENCIA } from '@/lib/entregado-misiones-anteriores'
import type { Prisma } from '@prisma/client'
import { executeSerializableWithRetry } from '@/lib/serializable'
import { colisionConsecutivoDespacho } from './despacho-jornada.service'
import { acquireAdvisoryLockTx, withAdvisoryLock } from '@/lib/locks'
import { ReservaParcialError } from './reserva-parcial.service'
import { calcularDisponibilidadFisicaPrisma, PRODUCTOS_DISPONIBILIDAD, type DisponibilidadFisica } from './disponibilidad-fisica.service'

/** #452: el límite del vehículo no es mercancía disponible.
 * Toda lectura/escritura de compromisos se hace bajo EMBARQUE_CARGA. */
export class CompromisoFisicoError extends Error {
  constructor(readonly code: 'DISPONIBILIDAD_INSUFICIENTE' | 'CARGA_NO_VERIFICADA' | 'RESERVA_REQUIERE_REASIGNAR', message: string) {
    super(message)
  }
}

export async function leerCapacidadComprometida(tx: Prisma.TransactionClient, embarqueId: string): Promise<DisponibilidadFisica | null> {
  if (!await tx.embarqueCarga.findFirst({ where: { embarqueId }, select: { id: true } })) return null
  try {
    return await calcularDisponibilidadFisicaPrisma(tx, embarqueId)
  } catch (error) {
    if (error instanceof ReservaParcialError)
      throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', 'Revisa la asignación parcial de este embarque. No se pudo verificar la reserva.')
    if (error instanceof EvidenciaEntregaMisionError)
      throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', MENSAJE_ENTREGA_MISION_SIN_EVIDENCIA)
    if (error instanceof Error && error.message.startsWith('REGALO_MISION_SIN_EVIDENCIA:'))
      throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', 'Revisa las entregas y regalos de este embarque antes de prometer más mercancía.')
    throw error
  }
}

/** Orden compartido con edición/entrega: PEDIDO(s) ordenados, después CARGA.
 * Nunca se abre otra transacción dentro de un candado. */
export function conPedidosYEmbarque<T>(embarqueId: string, pedidoIds: readonly string[], fn: (tx: Prisma.TransactionClient) => Promise<T>, despacho = false): Promise<T> {
  const ids = [...new Set(pedidoIds)].sort()
  if (despacho) return executeSerializableWithRetry(async tx => {
    for (const id of ids) await acquireAdvisoryLockTx(tx, 'PEDIDO', id)
    await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', embarqueId)
    return fn(tx)
  }, `embarque-despacho:${embarqueId}`, colisionConsecutivoDespacho)
  if (ids.length === 0) return withAdvisoryLock('EMBARQUE_CARGA', embarqueId, fn)
  return withAdvisoryLock('PEDIDO', ids[0], async tx => {
    for (const id of ids.slice(1)) await acquireAdvisoryLockTx(tx, 'PEDIDO', id)
    await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', embarqueId)
    return fn(tx)
  })
}

/** Se invoca después de adquirir PEDIDO y CARGA, antes de mutar cantidades. */
export async function prepararAumentoCompromiso(tx: Prisma.TransactionClient, embarqueId: string) {
  const embarque = await tx.embarque.findUniqueOrThrow({ where: { id: embarqueId }, select: { estado: true } })
  if (embarque.estado !== 'ABIERTO' && embarque.estado !== 'EN_RUTA')
    throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', 'Este embarque ya no permite aumentar pedidos; verifica su estado.')
  return { estado: embarque.estado, antes: await leerCapacidadComprometida(tx, embarqueId) }
}

/** Comparar antes/después permite reparar un déficit legado sin prohibir la
 * recuperación; nunca ampliar un déficit por producto. Un plan ABIERTO sin
 * carga registrada no es una promesa física, pero EN_RUTA requiere evidencia. */
export async function exigirCompromisoFisico(
  tx: Prisma.TransactionClient,
  embarqueId: string,
  estado: string,
  antes: DisponibilidadFisica | null,
): Promise<void> {
  const despues = await leerCapacidadComprometida(tx, embarqueId)
  if (!despues) {
    if (estado === 'ABIERTO') return
    throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', 'No hay carga física verificada en este embarque. Revisa la mercancía antes de asignar pedidos.')
  }
  const faltantes = PRODUCTOS_DISPONIBILIDAD.filter(p => despues.disponible[p] < Math.min(0, antes?.disponible[p] ?? 0))
  if (faltantes.length) {
    const detalle = faltantes.map(p => `${p}: faltan ${-despues.disponible[p]}`).join('; ')
    throw new CompromisoFisicoError('DISPONIBILIDAD_INSUFICIENTE', `No hay mercancía libre suficiente (${detalle}). Revisa la carga o reprograma el pedido.`)
  }
}

/** Un despacho no puede salir con déficit preexistente. El embarque
 * administrativo realmente vacío sigue permitido por el contrato anterior. */
export async function exigirDespachoFisico(tx: Prisma.TransactionClient, embarqueId: string): Promise<void> {
  const capacidad = await leerCapacidadComprometida(tx, embarqueId)
  if (!capacidad) {
    const [pedidos, cargaCompat, movimientos] = await Promise.all([
      tx.pedido.count({ where: { embarqueId } }),
      tx.embarqueProducto.count({ where: { embarqueId, cargadas: { gt: 0 } } }),
      tx.embarqueMovimiento.count({ where: { embarqueId } }),
    ])
    if (!pedidos && !cargaCompat && !movimientos) return
    throw new CompromisoFisicoError('CARGA_NO_VERIFICADA', 'Registra y verifica la carga física antes de despachar este embarque.')
  }
  const faltantes = PRODUCTOS_DISPONIBILIDAD.filter(p => capacidad.disponible[p] < 0)
  if (faltantes.length) {
    const detalle = faltantes.map(p => `${p}: faltan ${-capacidad.disponible[p]}`).join('; ')
    throw new CompromisoFisicoError('DISPONIBILIDAD_INSUFICIENTE', `No se puede despachar con mercancía comprometida faltante (${detalle}).`)
  }
}


/** Los ajustes comerciales no amplían ni sustituyen implícitamente una
 * asignación física. Replanificar antes de modificar la cantidad reservada. */
export async function exigirSinReservaParcialActiva(tx: Prisma.TransactionClient, pedidoId:string) {
  const p=await tx.pedido.findUnique({where:{id:pedidoId},select:{embarqueId:true,reservaParcialEmbarque:true}})
  if(p?.embarqueId && p.reservaParcialEmbarque!=null)
    throw new CompromisoFisicoError('RESERVA_REQUIERE_REASIGNAR','Este pedido tiene una asignación parcial. Revisa o libera su asignación antes de cambiar la cantidad del pedido.')
}
