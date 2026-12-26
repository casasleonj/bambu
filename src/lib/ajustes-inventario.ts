// #1029 HU-03-B — ajustes de inventario hechos al revisar un caso. Cada uno entra en el día en que se registró (el
// primer día sin cerrar) sumando al esperado de ese día: no cambian el inicial ni un cierre ya guardado. Solo lectura.
import type { Prisma } from '@prisma/client'
import type { RangoDia } from './unidades-entregadas-dia'
import { PRODUCTOS_INVENTARIO, type PorProducto } from './salidas-fabrica'

export async function ajustesInventarioEntre(db: Pick<Prisma.TransactionClient, 'ajusteInventario'>, rango: RangoDia): Promise<PorProducto> {
  const res: PorProducto = { PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: 0 }
  if (+rango.desde >= +rango.hasta) return res
  const filas = await db.ajusteInventario.groupBy({
    by: ['producto'], where: { dia: { gte: rango.desde, lt: rango.hasta } }, _sum: { cantidad: true },
  })
  for (const f of filas) {
    if ((PRODUCTOS_INVENTARIO as readonly string[]).includes(f.producto)) res[f.producto as keyof PorProducto] += f._sum.cantidad ?? 0
  }
  return res
}
