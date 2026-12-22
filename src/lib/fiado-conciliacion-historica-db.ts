import type { PrismaClient } from '@prisma/client'
import { pedidosEnAuditorias865, reconstruirEvidenciaFifo865 } from './fiado-conciliacion-historica'

const LIMITE_AUDITORIAS = 500

/** #865: diagnóstico consistente bajo una sola fotografía de la BD. Solo se invoca internamente
 * hasta que exista una superficie aprobada con autorización ADMIN/ASISTENTE y pruebas de roles. */
export async function leerEvidenciaFifo865(
  db: Pick<PrismaClient, '$transaction'>, clienteId: string, ventana: { desde: Date; hasta: Date },
) {
  const desde = ventana.desde.getTime()
  const hasta = ventana.hasta.getTime()
  if (!clienteId.trim() || !Number.isFinite(desde) || !Number.isFinite(hasta) || desde >= hasta) {
    throw new RangeError('VENTANA_CONCILIACION_INVALIDA')
  }
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const filas = await tx.historial.findMany({
      where: { entidad: 'Pedido', accion: 'UPDATE', registroId: clienteId,
        fecha: { gte: ventana.desde, lt: ventana.hasta }, datos: { contains: 'COBRO_FIADO_V2' } },
      orderBy: [{ fecha: 'asc' }, { id: 'asc' }],
      take: LIMITE_AUDITORIAS + 1,
      select: { id: true, fecha: true, datos: true },
    })
    if (filas.length > LIMITE_AUDITORIAS) {
      return { estado: 'ACOTAR_PERIODO', items: [] } as const
    }
    const ids = pedidosEnAuditorias865(filas, clienteId)
    const pedidos = []
    // Un período puede referenciar muchos pedidos históricos; no exceder el límite de parámetros PG.
    for (let i = 0; i < ids.length; i += 500) {
      pedidos.push(...await tx.pedido.findMany({
        where: { clienteId, id: { in: ids.slice(i, i + 500) } },
        select: { id: true, numero: true, negocioId: true },
      }))
    }
    return { estado: 'LECTURA', items: reconstruirEvidenciaFifo865(filas, clienteId, pedidos) } as const
  }, { isolationLevel: 'RepeatableRead' })
}
