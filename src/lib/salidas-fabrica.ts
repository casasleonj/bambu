// #1029 HU-03-B — lo que salió de la fábrica y lo que volvió en un intervalo, por producto.
// Sirve para pasar del conteo del sellador al inventario del cierre: lo cargado en un embarque ya no estaba en la
// fábrica cuando se contó, así que se resta al CARGARSE (no al entregarse); las entregas de pedidos sin embarque
// salen al entregarse; lo devuelto por un embarque cerrado vuelve al llegar. Solo lectura.
// «Vendido» del cierre sigue siendo `unidadesEntregadasDelDia` (lo entregado): son dos cuentas distintas a propósito.
import type { Prisma } from '@prisma/client'
import { detalleUnidadesEntregadasDelDia, type RangoDia } from './unidades-entregadas-dia'

export const PRODUCTOS_INVENTARIO = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON'] as const
export type ProductoInventario = (typeof PRODUCTOS_INVENTARIO)[number]
export type PorProducto = Record<ProductoInventario, number>

export interface MovimientoFabrica {
  salidas: PorProducto
  entradas: PorProducto
}

type Db = Pick<Prisma.TransactionClient, 'historial' | 'embarqueMovimiento' | 'pedido' | 'embarque'>

const cero = (): PorProducto => ({ PACA_AGUA: 0, PACA_HIELO: 0, BOTELLON: 0 })
const esProducto = (p: string): p is ProductoInventario => (PRODUCTOS_INVENTARIO as readonly string[]).includes(p)
const dentro = (d: Date | null | undefined, r: RangoDia) => !!d && +d >= +r.desde && +d < +r.hasta

export async function movimientoFabrica(db: Db, rango: RangoDia): Promise<MovimientoFabrica> {
  const res: MovimientoFabrica = { salidas: cero(), entradas: cero() }
  if (+rango.desde >= +rango.hasta) return res

  // 1. Entregas en el intervalo de pedidos que NO viajaron en un embarque (esos ya salieron al cargarse).
  const { detalle } = await detalleUnidadesEntregadasDelDia(db, rango)
  const ids = [...new Set(detalle.map((d) => d.pedidoId))]
  const enEmbarque = new Set(
    ids.length === 0 ? [] : (await db.pedido.findMany({
      where: { id: { in: ids }, OR: [{ embarqueId: { not: null } }, { embarqueOrigenId: { not: null } }] },
      select: { id: true },
    })).map((p) => p.id),
  )
  for (const d of detalle) {
    if (!enEmbarque.has(d.pedidoId) && esProducto(d.producto)) res.salidas[d.producto] += d.cantidad
  }

  // 2. Embarques del intervalo (cargas) y los que volvieron en él (devueltas). Un embarque cancelado no cuenta, como
  // en el stock disponible (#668).
  const margen = 2 * 86_400_000
  const embarques = await db.embarque.findMany({
    where: {
      estado: { not: 'CANCELADO' },
      OR: [
        { fecha: { gte: new Date(+rango.desde - margen), lt: rango.hasta } },
        { horaLlegada: { gte: rango.desde, lt: rango.hasta } },
      ],
    },
    select: {
      estado: true, createdAt: true, horaSalida: true, horaLlegada: true,
      pacasAgua: true, pacasHielo: true, devueltasAgua: true, devueltasHielo: true,
      cargas: { select: { createdAt: true, productos: { select: { producto: true, cantidad: true } } } },
      productos: { select: { producto: true, cargadas: true, devueltas: true } },
    },
  })
  for (const e of embarques) {
    if (e.cargas.length > 0) {
      for (const c of e.cargas) {
        if (!dentro(c.createdAt, rango)) continue
        for (const p of c.productos) if (esProducto(p.producto)) res.salidas[p.producto] += p.cantidad
      }
    } else if (dentro(e.horaSalida ?? e.createdAt, rango)) {
      // Embarque anterior al registro de cargas: lo cargado sale cuando salió el embarque.
      if (e.productos.length > 0) {
        for (const p of e.productos) if (esProducto(p.producto)) res.salidas[p.producto] += p.cargadas
      } else {
        res.salidas.PACA_AGUA += e.pacasAgua
        res.salidas.PACA_HIELO += e.pacasHielo
      }
    }
    if (e.estado === 'CERRADO' && dentro(e.horaLlegada, rango)) {
      if (e.productos.length > 0) {
        for (const p of e.productos) if (esProducto(p.producto)) res.entradas[p.producto] += p.devueltas
      } else {
        res.entradas.PACA_AGUA += e.devueltasAgua
        res.entradas.PACA_HIELO += e.devueltasHielo
      }
    }
  }
  return res
}
