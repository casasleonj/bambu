import type { Prisma } from '@prisma/client'
import type { SeleccionCuentasFactura } from './factura-identidad-comercial'

/**
 * Mismo vínculo verificado que la proyección. El negocio tiene que constar
 * en el pedido, pertenecer al mismo titular y coincidir con Factura.negocioId
 * si la factura lo conserva. No se filtra por nombre.
 */
export function whereFacturaNegocio(clienteId: string, negocioId: string): Prisma.FacturaWhereInput {
  return {
    clienteId,
    pedido: {
      clienteId,
      negocioId,
      negocio: { clienteId, id: negocioId },
    },
    OR: [{ negocioId: null }, { negocioId }],
  }
}

export function whereFacturaCuentas(
  clienteId: string, seleccion: SeleccionCuentasFactura,
): Prisma.FacturaWhereInput {
  if (seleccion.tipo === 'TODAS') return { clienteId }
  const alternativas = seleccion.negocioIds.map(id => whereFacturaNegocio(clienteId, id))
  if (seleccion.personal) alternativas.push({
    clienteId, negocioId: null, pedido: { clienteId, negocioId: null },
  })
  return { clienteId, OR: alternativas }
}

/** Un ID de otra cuenta o inexistente no puede producir un consolidado parcial silencioso. */
export async function verificarSeleccionCuentas(
  db: Pick<import('@prisma/client').PrismaClient, 'negocio'>,
  clienteId: string,
  seleccion: SeleccionCuentasFactura,
): Promise<boolean> {
  if (seleccion.tipo === 'TODAS' || seleccion.negocioIds.length === 0) return true
  const presentes = await db.negocio.findMany({
    where: { id: { in: seleccion.negocioIds }, clienteId },
    select: { id: true },
  })
  return presentes.length === seleccion.negocioIds.length
}
