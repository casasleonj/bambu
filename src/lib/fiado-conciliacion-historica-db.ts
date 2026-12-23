import type { PrismaClient, Prisma } from '@prisma/client'
import { clienteIdDeLectura } from './clientes-unificacion'
import { pedidosEnAuditorias865, reconstruirEvidenciaFifo865, type AuditoriaFifo865, type EvidenciaFifo865, type VinculoPagoFifo865 } from './fiado-conciliacion-historica'

import { idResultadoFiado } from './fiados-cobro-server'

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

/** Nexo verificable de un Pago concreto con la auditoría de su entrega.
 * No prueba intención, confirmación de caja ni disponibilidad: esos hechos
 * se verifican aparte. Solo acredita el primer patrón inequívoco del legado,
 * con offlineId persistido por el escritor y una única aplicación a ese pedido.
 * No busca coincidencias por fechas/montos y no escribe. La extensión a otros
 * patrones debe apoyarse en otra evidencia real, no en un nexo fabricado.
 */
type NexoPagoFifo865 =
  | { estado: 'NO_ACREDITADO' }
  | { estado: 'ACREDITADO'; vinculo: Extract<VinculoPagoFifo865, { estado: 'ACREDITADO' }>;
      traza: Extract<EvidenciaFifo865, { estado: 'TRAZA_REGISTRADA' }> }

export async function leerNexoPagoFifo865(
  tx: Pick<Prisma.TransactionClient, 'clienteUnificacion' | 'historial' | 'pago' | 'pedido'>,
  clienteId: string,
  pagoId: string,
): Promise<NexoPagoFifo865> {
  const pendiente: NexoPagoFifo865 = { estado: 'NO_ACREDITADO' }
  const titular = await clienteIdDeLectura(tx, clienteId)
  const pago = await tx.pago.findFirst({
    where: { id: pagoId, pedido: { clienteId: titular } },
    select: { id: true, pedidoId: true, offlineId: true, recibidoPorId: true },
  })
  if (!pago?.offlineId?.trim() || !pago.recibidoPorId) return pendiente
  const auditoriaId = idResultadoFiado(`entrega:${pago.offlineId}`)
  const fila = await tx.historial.findUnique({
    where: { id: auditoriaId },
    select: { id: true, fecha: true, datos: true, registroId: true, entidad: true, accion: true },
  })
  if (!fila || fila.entidad !== 'Pedido' || fila.accion !== 'UPDATE' ||
      await clienteIdDeLectura(tx, fila.registroId) !== titular) return pendiente
  const ids = pedidosEnAuditorias865([fila], fila.registroId)
  const pedidos = await tx.pedido.findMany({
    where: { clienteId: titular, id: { in: ids } },
    select: { id: true, numero: true, negocioId: true },
  })
  const [traza] = reconstruirEvidenciaFifo865([fila], fila.registroId, pedidos)
  if (traza?.estado !== 'TRAZA_REGISTRADA' || traza.referenciaBatch !== pago.offlineId ||
      traza.recibidoPorId !== pago.recibidoPorId) return pendiente
  // El offlineId no es único: se lee el batch entero para detectar colisiones,
  // aplicaciones ambiguas y cobros de terceros, sin devolver información ajena.
  const batch = await tx.pago.findMany({
    where: { offlineId: pago.offlineId },
    take: 1001,
    select: { id: true, pedidoId: true, monto: true, recibidoPorId: true, regularizacionId: true,
      pedido: { select: { clienteId: true } } },
  })
  if (batch.length === 0 || batch.length > 1000) return pendiente
  const sumas = new Map<string, number>()
  for (const filaPago of batch) {
    const cents = Math.round(Number(filaPago.monto) * 100)
    if (!Number.isSafeInteger(cents) || cents <= 0 || filaPago.regularizacionId ||
        filaPago.recibidoPorId !== pago.recibidoPorId || filaPago.pedido.clienteId !== titular) return pendiente
    sumas.set(filaPago.pedidoId, (sumas.get(filaPago.pedidoId) ?? 0) + cents)
  }
  if (sumas.size !== traza.aplicaciones.length || traza.aplicaciones.some(a => sumas.get(a.pedido.id) !== a.montoCentavos))
    return pendiente
  const delPedido = batch.filter(p => p.pedidoId === pago.pedidoId)
  if (delPedido.length !== 1 || delPedido[0].id !== pago.id) return pendiente
  return { estado: 'ACREDITADO', traza, vinculo: { estado: 'ACREDITADO', auditoriaId: fila.id, pagoId: pago.id, evidenciaRef: `Historial:${fila.id}/Pago:${pago.id}` } }
}

export async function acreditarVinculoPagoFifo865(
  tx: Pick<Prisma.TransactionClient, 'clienteUnificacion' | 'historial' | 'pago' | 'pedido'>,
  clienteId: string,
  pagoId: string,
): Promise<VinculoPagoFifo865> {
  const resultado = await leerNexoPagoFifo865(tx, clienteId, pagoId)
  return resultado.estado === 'ACREDITADO' ? resultado.vinculo : resultado
}

type CajaPago865 =
  | { confirmacionCaja: 'CONFIRMADA'; evidenciaCajaRef: string }
  | { confirmacionCaja: 'PENDIENTE'; evidenciaCajaRef: null }

/** Evidencia de recepción específica del Pago, no de la suma de una caja.
 * El efectivo CONFIRMADO al capturarse NO prueba entrega al encargado.
 * La ausencia de una entrega exacta o confirmación digital explícita exige
 * revisión de soporte; no significa que el dinero no se entregó.
 * No sustituye la verificación de disponibilidad neta ni de intención.
 */
export async function acreditarCajaPago865(
  tx: Pick<Prisma.TransactionClient, 'clienteUnificacion' | 'pago'>,
  clienteId: string,
  pagoId: string,
  montoCentavos: number,
): Promise<CajaPago865> {
  const pendiente: CajaPago865 = { confirmacionCaja: 'PENDIENTE', evidenciaCajaRef: null }
  if (!Number.isSafeInteger(montoCentavos) || montoCentavos <= 0) return pendiente
  const titular = await clienteIdDeLectura(tx, clienteId)
  const pago = await tx.pago.findFirst({
    where: { id: pagoId, pedido: { clienteId: titular } },
    select: {
      id: true, monto: true, metodo: true, regularizacionId: true, confirmacion: true, confirmadoPorId: true, confirmadoAt: true,
      entregaEncargado: { select: { id: true, monto: true } },
      abonoEspejo: { select: { origenCobro: true, entregaEncargado: { select: { id: true, monto: true } } } },
    },
  })
  if (!pago || pago.regularizacionId || pago.confirmacion !== 'CONFIRMADO') return pendiente
  const pagoCentavos = Math.round(Number(pago.monto) * 100)
  if (pagoCentavos < montoCentavos) return pendiente
  if (pago.metodo === 'EFECTIVO') {
    const espejo = pago.abonoEspejo?.origenCobro === 'ESPEJO_PAGO' ? pago.abonoEspejo.entregaEncargado : null
    // La evidencia no puede contarse por dos anclas del mismo cobro.
    if (pago.entregaEncargado && espejo) return pendiente
    const entrega = pago.entregaEncargado ?? espejo
    if (!entrega) return pendiente
    const entregadoCentavos = Math.round(Number(entrega.monto) * 100)
    if (entregadoCentavos < montoCentavos || entregadoCentavos > pagoCentavos) return pendiente
    return { confirmacionCaja: 'CONFIRMADA', evidenciaCajaRef: `EntregaEncargadoItem:${entrega.id}` }
  }
  if (['NEQUI', 'TRANSFERENCIA', 'DAVIPLATA'].includes(pago.metodo) &&
      pago.confirmacion === 'CONFIRMADO' && pago.confirmadoPorId && pago.confirmadoAt && pago.confirmadoAt.getTime() <= Date.now())
    return { confirmacionCaja: 'CONFIRMADA', evidenciaCajaRef: `PagoConfirmacion:${pago.id}:${pago.confirmadoAt.toISOString()}` }
  return pendiente
}
