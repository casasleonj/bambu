// Lectura acotada de una factura. El llamador debe compartir la misma
// transacción de lectura con factura e historial de recibos para evitar
// interpretar estados de dos instantes diferentes.
import type { Prisma } from '@prisma/client'
import type { HistorialPagos } from './factura-historial-pagos'
import { proyectarReaplicaciones865 } from './factura-reaplicaciones-865'

export async function leerReaplicacionesFactura865(
  tx: Pick<Prisma.TransactionClient, 'fiadoConciliacion'>,
  facturaId: string, historial: HistorialPagos, totalCanonicoCentavos: number,
) {
  const filas = await tx.fiadoConciliacion.findMany({
    where: { OR: [{ facturaOrigenId: facturaId }, { facturaDestinoId: facturaId }] },
    select: {
      id: true, facturaOrigenId: true, facturaDestinoId: true, pagoR1Id: true, pagoR2Id: true,
      monto: true, fechaRecepcionR2: true, createdAt: true, pagoR2: { select: { metodo: true } },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  // Preservar el contrato histórico de facturas sin conciliación.
  // Una divergencia anterior a #865 no se convierte en alerta #865.
  if (filas.length === 0) return { estado: 'NO_APLICA' } as const
  return proyectarReaplicaciones865(facturaId, historial, filas.map(f => ({
    id: f.id, facturaOrigenId: f.facturaOrigenId, facturaDestinoId: f.facturaDestinoId,
    pagoR1Id: f.pagoR1Id, pagoR2Id: f.pagoR2Id, montoCentavos: Math.round(Number(f.monto) * 100),
    fechaRecepcionR2: f.fechaRecepcionR2.toISOString(), fechaActo: f.createdAt.toISOString(),
    metodoR2: String(f.pagoR2.metodo),
  })), totalCanonicoCentavos)
}
