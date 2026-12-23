import type { PrismaClient } from '@prisma/client'
import { clienteIdDeLectura } from './clientes-unificacion'
import { pedidosEnAuditorias865, reconstruirEvidenciaFifo865, type AuditoriaFifo865, type EvidenciaFifo865 } from './fiado-conciliacion-historica'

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
    const titular = await clienteIdDeLectura(tx, clienteId)
    // N:1: los pedidos se trasladaron al titular vigente; la auditoría conserva
    // su identidad original. EXISTS evita enumerar una lista ilimitada de alias
    // y el límite se aplica al conjunto entero, nunca a cada identidad.
    const filas = await tx.$queryRaw<(AuditoriaFifo865 & { registroId: string })[]>`
      SELECT h.id, h.fecha, h.datos, h."registroId"
      FROM "Historial" h
      WHERE h.entidad = 'Pedido' AND h.accion = 'UPDATE'
        AND h.fecha >= ${ventana.desde} AND h.fecha < ${ventana.hasta}
        AND strpos(h.datos, 'COBRO_FIADO_V2') > 0
        AND (h."registroId" = ${titular} OR EXISTS (
          SELECT 1 FROM "ClienteUnificacion" u
          WHERE u."origenId" = h."registroId" AND u."destinoId" = ${titular}
        ))
      ORDER BY h.fecha ASC, h.id ASC
      LIMIT ${LIMITE_AUDITORIAS + 1}
    `
    if (filas.length > LIMITE_AUDITORIAS) {
      return { estado: 'ACOTAR_PERIODO', items: [] } as const
    }
    const porIdentidad = new Map<string, AuditoriaFifo865[]>()
    for (const fila of filas) {
      const grupo = porIdentidad.get(fila.registroId) ?? []
      grupo.push(fila)
      porIdentidad.set(fila.registroId, grupo)
    }
    const grupos = [...porIdentidad].map(([identidad, filas]) =>
      ({ identidad, filas, ids: pedidosEnAuditorias865(filas, identidad) }))
    const ids = [...new Set(grupos.flatMap(grupo => grupo.ids))]
    const pedidos = []
    // Un período puede referenciar muchos pedidos históricos; no exceder el límite de parámetros PG.
    for (let i = 0; i < ids.length; i += 500) {
      pedidos.push(...await tx.pedido.findMany({
        where: { clienteId: titular, id: { in: ids.slice(i, i + 500) } },
        select: { id: true, numero: true, negocioId: true },
      }))
    }
    const porPedido = new Map(pedidos.map(pedido => [pedido.id, pedido]))
    const evidencia = new Map<string, EvidenciaFifo865>()
    for (const grupo of grupos) {
      // Cada parser indexa únicamente sus referencias: no construir 500 veces
      // el índice de todos los pedidos del titular.
      const pedidosGrupo = grupo.ids.flatMap(id => {
        const pedido = porPedido.get(id)
        return pedido ? [pedido] : []
      })
      for (const item of reconstruirEvidenciaFifo865(grupo.filas, grupo.identidad, pedidosGrupo)) {
        evidencia.set(item.auditoriaId, item)
      }
    }
    // Recuperar el orden global de la consulta, no el orden de los grupos.
    const items = filas.map(fila => {
      const item = evidencia.get(fila.id)
      if (!item) throw new Error('EVIDENCIA_FIFO_INCOMPLETA')
      return item
    })
    return { estado: 'LECTURA', items } as const
  }, { isolationLevel: 'RepeatableRead' })
}
