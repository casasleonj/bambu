// #1029 HU-03-B — lo que salió de la fábrica y lo que volvió en un intervalo, por producto.
// Sirve para pasar del conteo del sellador al inventario del cierre: lo cargado en un embarque ya no estaba en la
// fábrica cuando se contó, así que se resta al CARGARSE (no al entregarse); las entregas de pedidos sin embarque
// salen al entregarse; lo devuelto por un embarque cerrado vuelve al llegar. Solo lectura.
// «Vendido» del cierre sigue siendo `unidadesEntregadasDelDia` (lo entregado): son dos cuentas distintas a propósito.
import type { Prisma } from '@prisma/client'
import { deltaEdicionCarga } from './edicion-carga'
import { filtroEdicionCarga, leerConciliacionesCarga, proyectarCarga, type CambioDocumental } from './conciliacion-carga'
import { detalleUnidadesEntregadasDelDia, origenSalidaArqueo, type RangoDia } from './unidades-entregadas-dia'

export const PRODUCTOS_INVENTARIO = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON'] as const
export type ProductoInventario = (typeof PRODUCTOS_INVENTARIO)[number]
export type PorProducto = Record<ProductoInventario, number>

export interface MovimientoFabrica {
  salidas: PorProducto
  entradas: PorProducto
  inciertos?: ProductoInventario[]
  correccionesCarga?: CambioDocumental[]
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
  const ids = [...new Set(detalle.filter(d => origenSalidaArqueo(d) === undefined).map(d => d.pedidoId))]
  const enEmbarque = new Set(
    ids.length === 0 ? [] : (await db.pedido.findMany({
      where: { id: { in: ids }, OR: [{ embarqueId: { not: null } }, { embarqueOrigenId: { not: null } }] },
      select: { id: true },
    })).map((p) => p.id),
  )
  for (const d of detalle) {
    const origen = origenSalidaArqueo(d)
    const desdeEmbarque = origen === undefined ? enEmbarque.has(d.pedidoId) : origen !== null
    if (!desdeEmbarque && esProducto(d.producto)) res.salidas[d.producto] += d.cantidad
  }

  // Una corrección autorizada modifica la cantidad física de carga en ese
  // momento, no el registro original. Otros ajustes en vehículo no son
  // movimientos de fábrica. Se excluyen cancelados igual que en las cargas.
  const esEdicion = filtroEdicionCarga
  const inciertos = new Set<ProductoInventario>()

  // 2. Embarques del intervalo (cargas) y los que volvieron en él (devueltas). Un embarque cancelado no cuenta, como
  // en el stock disponible (#668).
  const margen = 2 * 86_400_000
  const embarques = await db.embarque.findMany({
    where: {
      estado: { not: 'CANCELADO' },
      OR: [
        { fecha: { gte: new Date(+rango.desde - margen), lt: rango.hasta } },
        { horaLlegada: { gte: rango.desde, lt: rango.hasta } },
        // Una misión antigua puede recibir una recarga hoy. Se filtra por el
        // hecho físico de carga, nunca por antigüedad de la misión.
        { cargas: { some: { createdAt: { gte: rango.desde, lt: rango.hasta } } } },
        { movimientos: { some: { ...esEdicion, createdAt: { gte: rango.desde, lt: rango.hasta } } } },
      ],
    },
    select: {
      id: true, estado: true, createdAt: true, horaSalida: true, horaLlegada: true,
      pacasAgua: true, pacasHielo: true, devueltasAgua: true, devueltasHielo: true,
      cargas: { select: { id: true, createdAt: true, productos: { select: { producto: true, cantidad: true } } } },
      productos: { select: { producto: true, cargadas: true, devueltas: true } },
      movimientos: { where: esEdicion, select: { id: true, producto: true, cantidad: true, authorization: true, metadata: true, createdAt: true } },
    },
  })
  const conciliaciones = await leerConciliacionesCarga(db, embarques.map(e => e.id))
  for (const e of embarques) {
    for (const p of PRODUCTOS_INVENTARIO) {
      const { cargas, cambios, correcciones, discrepancia, invalida } = proyectarCarga(e, p, conciliaciones)
      const relevante = cargas.some(c => dentro(c.fecha, rango)) || cambios.some(c => dentro(c.createdAt, rango)) ||
        (e.estado === 'CERRADO' && dentro(e.horaLlegada, rango) && ((e.productos.find(x => x.producto === p)?.devueltas ?? 0) > 0 || cargas.length > 0))
      if (relevante && (discrepancia || invalida)) inciertos.add(p)
      for (const c of cambios) {
        try {
          const delta = deltaEdicionCarga(c)
          if (dentro(c.createdAt, rango)) {
            if (delta > 0) res.salidas[p] += delta
            else res.entradas[p] -= delta
          }
        } catch { if (relevante) inciertos.add(p) }
      }
      for (const c of cargas) if (dentro(c.fecha, rango)) res.salidas[p] += c.cantidad
      const efectivas = correcciones.filter(c => dentro(c.efectiva, rango))
      if (efectivas.length) (res.correccionesCarga ??= []).push(...efectivas)
    }
    if (!e.cargas.length && dentro(e.horaSalida ?? e.createdAt, rango)) {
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
  if (inciertos.size) res.inciertos = [...inciertos]
  return res
}
