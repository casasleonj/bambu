import type { Prisma } from '@prisma/client'
import { armarHistorialPagos } from './factura-historial-pagos'

/** Recibos originales y sus correcciones en el mismo snapshot que la factura. */
export async function leerHistorialFactura(tx: Pick<Prisma.TransactionClient, 'pago' | 'abono'>, facturaId: string, pedidoId: string) {
  const [pagos, abonosConCorreccion] = await Promise.all([
    tx.pago.findMany({
      where: { pedidoId: pedidoId },
      select: {
        id: true, metodo: true, monto: true, createdAt: true, ocurridoAt: true, confirmacion: true,
        // ADR-002: correcciones ancladas al pago (existen solo si el pago no tiene abono).
        correcciones: {
          select: {
            id: true, numero: true, tipo: true, montoRevertido: true, motivo: true, createdAt: true,
            autorizadoPor: { select: { nombre: true, username: true } },
          },
        },
      },
    }),
    tx.abono.findMany({
      where: { facturaId: facturaId },
      select: {
        id: true, numero: true, monto: true, metodoPago: true, fecha: true, pagoOrigenId: true,
        correcciones: {
          select: {
            id: true, numero: true, tipo: true, montoRevertido: true, motivo: true, createdAt: true,
            autorizadoPor: { select: { nombre: true, username: true } },
          },
        },
      },
    }),
  ])
  return armarHistorialPagos(
    pagos.map((p) => ({
      ...p, metodo: String(p.metodo), confirmacion: String(p.confirmacion),
      correcciones: p.correcciones.map((c) => ({ ...c, autorizadoPor: c.autorizadoPor?.nombre?.trim() || c.autorizadoPor?.username || null })),
    })),
    abonosConCorreccion.map((a) => ({
      ...a,
      correcciones: a.correcciones.map((c) => ({ ...c, autorizadoPor: c.autorizadoPor?.nombre?.trim() || c.autorizadoPor?.username || null })),
    })),
  )
}
