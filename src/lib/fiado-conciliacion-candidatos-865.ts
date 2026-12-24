import type { PrismaClient } from '@prisma/client'
import { clienteIdDeLectura } from './clientes-unificacion'
import { leerNexoPagoFifo865 } from './fiado-conciliacion-historica-db'
import { pedidoOrigenEnAuditoria865 } from './fiado-conciliacion-historica'
import { idResultadoFiado } from './fiados-cobro-server'

/** Selección administrativa de R2. La traza puede probar la aplicación FIFO,
 * pero no la intención del pagador ni la existencia de R1. Nada se escribe. */
export async function leerCandidatosConciliacion865(
  db: Pick<PrismaClient, '$transaction'>,
  facturaDestinoId: string,
  ventana?: { desde: Date; hasta: Date },
) {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const destino = await tx.factura.findUnique({
      where: { id: facturaDestinoId },
      select: { id: true, numero: true, clienteId: true, negocioId: true, saldo: true, estado: true,
        pedido: { select: { id: true, clienteId: true, negocioId: true, estadoEntrega: true } } },
    })
    if (!destino || destino.estado === 'ANULADA' ||
      ['ANULADO','CANCELADO'].includes(destino.pedido.estadoEntrega) ||
      destino.clienteId !== destino.pedido.clienteId || destino.negocioId !== destino.pedido.negocioId ||
      destino.clienteId !== await clienteIdDeLectura(tx, destino.clienteId)) {
      return { estado: 'REQUIERE_REVISION', motivo: 'IDENTIDAD_INCONSISTENTE' } as const
    }
    if (destino.pedido.estadoEntrega !== 'ENTREGADO') return { estado: 'REQUIERE_REVISION', motivo: 'ENTREGA_PENDIENTE' } as const
    if (await tx.fiadoConciliacion.findFirst({where:{OR:[{facturaOrigenId:destino.id},{facturaDestinoId:destino.id}]},select:{id:true}}))
      return { estado: 'REQUIERE_REVISION', motivo: 'RECIBO_REUTILIZADO' } as const
    const grupo = { clienteId: destino.clienteId, negocioId: destino.negocioId }
    const pagos = await tx.pago.findMany({
      where: {
        pedido: { ...grupo, id: { not: destino.pedido.id }, estadoEntrega: 'ENTREGADO',
          factura: { is: { ...grupo, estado: { not: 'ANULADA' } } } },
        regularizacionId: null, offlineId: { not: null }, recibidoPorId: { not: null },
        conciliacionReciboReaplicado: null, conciliacionReciboHistorico: null,
        ...(ventana ? { createdAt: { gte: ventana.desde, lt: ventana.hasta } } : {}),
      },
      select: { id: true, offlineId: true, metodo: true, monto: true, createdAt: true, ocurridoAt: true,
        recibidoPor: { select: { id: true, nombre: true } },
        pedido: { select: { factura: { select: { id: true, numero: true } } } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 51,
    })
    if (pagos.length > 50) return { estado: 'ACOTAR_PERIODO' } as const
    // Buscar los identificadores exactos en una sola lectura. El filtro solo
    // descarta; toda selección sigue pasando la acreditación del batch completo.
    const idsAuditoria = [...new Set(pagos.flatMap(p => p.offlineId ? [idResultadoFiado(`entrega:${p.offlineId}`)] : []))]
    const auditorias = await tx.historial.findMany({
      where: { id: { in: idsAuditoria }, entidad: 'Pedido', accion: 'UPDATE' },
      select: { id: true, datos: true },
    })
    const relevantes = new Set(auditorias.filter(a => pedidoOrigenEnAuditoria865(a.datos) === destino.pedido.id).map(a => a.id))
    const candidatos = []
    for (const pago of pagos) {
      const factura = pago.pedido.factura
      if (!factura || !pago.recibidoPor || !pago.offlineId || !relevantes.has(idResultadoFiado(`entrega:${pago.offlineId}`))) continue
      const nexo = await leerNexoPagoFifo865(tx, grupo.clienteId, pago.id)
      if (nexo.estado !== 'ACREDITADO' || nexo.traza.pedidoOrigen.id !== destino.pedido.id) continue
      candidatos.push({
        pagoId: pago.id, facturaOrigen: factura,
        receptor: pago.recibidoPor, fecha: (pago.ocurridoAt ?? pago.createdAt).toISOString(),
        montoCentavos: Math.round(Number(pago.monto) * 100), metodo: pago.metodo,
      })
    }
    return { estado: 'LECTURA', facturaDestino: { id: destino.id, numero: destino.numero, saldoCentavos: Math.round(Number(destino.saldo) * 100) },
      candidatos } as const
  }, { isolationLevel: 'RepeatableRead', maxWait: 3000, timeout: 20000 })
}
