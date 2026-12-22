import type { Prisma } from '@prisma/client'

export const ACCION_CORRECCION_INVENTARIO_CIERRE = 'CORRECCION_INVENTARIO_CIERRE_V1'

/**
 * El reporte conserva el conteo al cierre; la apertura arrastra las salidas verificadas
 * posteriores. Solo se aplica a cierres con un ajuste explícito y auditado. No infiere
 * ajustes sobre cierres históricos que no tengan esa evidencia.
 */
export async function leerArrastreCorregidoAgua(
  db: Pick<Prisma.TransactionClient, 'historial'>,
  cierre: { id: string; stockFinAgua: number | null },
  base: number,
): Promise<number> {
  const ajustes = await db.historial.findMany({
    where: { entidad: 'CierreDia', registroId: cierre.id, accion: ACCION_CORRECCION_INVENTARIO_CIERRE },
    select: { datos: true },
    take: 2,
  })
  if (ajustes.length === 0) return base
  if (ajustes.length !== 1) throw new Error('CORRECCION_INVENTARIO_CIERRE_DUPLICADA')

  const d: unknown = JSON.parse(ajustes[0].datos)
  if (typeof d !== 'object' || d === null || !('aguaEnCierre' in d) || !('aguaVendidaPoscierre' in d)) {
    throw new Error('CORRECCION_INVENTARIO_CIERRE_INVALIDA')
  }
  const { aguaEnCierre, aguaVendidaPoscierre } = d
  if (
    typeof aguaEnCierre !== 'number' || !Number.isSafeInteger(aguaEnCierre) ||
    aguaEnCierre !== cierre.stockFinAgua ||
    typeof aguaVendidaPoscierre !== 'number' || !Number.isSafeInteger(aguaVendidaPoscierre) ||
    aguaVendidaPoscierre < 0 || aguaVendidaPoscierre > aguaEnCierre
  ) {
    throw new Error('CORRECCION_INVENTARIO_CIERRE_INVALIDA')
  }
  return aguaEnCierre - aguaVendidaPoscierre
}
