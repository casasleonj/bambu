import { Prisma } from '@prisma/client'

type RangoPedido = { gte: Date; lt?: Date; lte?: Date }
type Grupo = { metodo: string; monto: Prisma.Decimal }

/**
 * Métodos de pago aplicados a los pedidos de un período. Mantiene la
 * clasificación histórica de los pagos ordinarios y desplaza únicamente
 * la porción R2 conciliada de la factura de origen a la de destino.
 * No interpreta esta proyección de cartera como ingresos físicos en caja.
 */
export async function leerMetodosAplicadosVentas(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  rango: RangoPedido,
): Promise<Record<string, number>> {
  const fin = rango.lt ?? rango.lte
  if (!fin || !Number.isFinite(+rango.gte) || !Number.isFinite(+fin)) return {}
  const hasta = rango.lt ? Prisma.sql`p.fecha < ${fin}` : Prisma.sql`p.fecha <= ${fin}`
  const grupos = await tx.$queryRaw<Grupo[]>`
    WITH pedidos_periodo AS (
      SELECT p.id FROM public."Pedido" p
      WHERE p.fecha >= ${rango.gte} AND ${hasta}
        AND p."estadoEntrega" NOT IN ('CANCELADO', 'ANULADO')
    ), valores AS (
      SELECT g.metodo::text AS metodo, SUM(g.monto) AS monto
        FROM public."Pago" g JOIN pedidos_periodo p ON p.id = g."pedidoId"
        GROUP BY g.metodo
      UNION ALL
      SELECT g.metodo::text, -SUM(c.monto)
        FROM pedidos_periodo p JOIN public."Factura" f ON f."pedidoId" = p.id
        JOIN public."FiadoConciliacion" c ON c."facturaOrigenId" = f.id
        JOIN public."Pago" g ON g.id = c."pagoR2Id"
        GROUP BY g.metodo
      UNION ALL
      SELECT g.metodo::text, SUM(c.monto)
        FROM pedidos_periodo p JOIN public."Factura" f ON f."pedidoId" = p.id
        JOIN public."FiadoConciliacion" c ON c."facturaDestinoId" = f.id
        JOIN public."Pago" g ON g.id = c."pagoR2Id"
        GROUP BY g.metodo
    )
    SELECT metodo, SUM(monto) AS monto FROM valores
    GROUP BY metodo HAVING SUM(monto) <> 0 ORDER BY metodo
  `
  return Object.fromEntries(grupos.map(g => [g.metodo, Number(g.monto)]))
}

/** Ingresos registrados de pedidos del período, sin el nuevo reconocimiento histórico #865.
 * Conserva el eje temporal por fecha de pedido del resumen existente.
 */
export async function leerCobrosRegistradosPedidosPeriodo(
  tx: Pick<Prisma.TransactionClient, 'pago'>,
  rango: Partial<RangoPedido>,
): Promise<number> {
  const r = await tx.pago.aggregate({
    where: { conciliacionReciboHistorico: null, pedido: { fecha: rango } },
    _sum: { monto: true },
  })
  return Number(r._sum.monto ?? 0)
}
