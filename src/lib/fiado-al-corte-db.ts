import type { Prisma } from '@prisma/client'
import { calcularFiadoAlCorte, type FiadoDePedidoAlCorte, type PedidoParaFiadoAlCorte } from './fiado-al-corte'

type Db = Pick<Prisma.TransactionClient, 'pedido' | 'receivableEntry' | 'historial' | 'fiadoConciliacion'>

const centavos = (valor: unknown): number => Math.round(Number(valor) * 100)

/** Fecha en que se anuló o canceló un pedido: la primera fila `UPDATE` de su historial con `estado` ANULADO o CANCELADO. */
function fechaDeAnulacion(filas: readonly { fecha: Date; datos: string }[]): Date | null {
  let primera: Date | null = null
  for (const fila of filas) {
    let datos: unknown
    try { datos = JSON.parse(fila.datos) } catch { continue }
    if (!datos || typeof datos !== 'object' || !('estado' in datos)) continue
    if (datos.estado !== 'ANULADO' && datos.estado !== 'CANCELADO') continue
    if (primera === null || fila.fecha.getTime() < primera.getTime()) primera = fila.fecha
  }
  return primera
}

/**
 * #1214: total de un pedido anulado o cancelado justo antes de la anulación, que lo deja en 0 (#512). La anulación no toca
 * las líneas, y en un pedido vigente la suma de sus subtotales es su total (rebajas y correcciones de precio incluidas).
 * Sin líneas no hay de dónde reconstruirlo: `null`.
 */
function totalPrevioAnulacion(items: readonly { subtotal: unknown }[]): number | null {
  return items.length === 0 ? null : items.reduce((s, i) => s + centavos(i.subtotal), 0)
}

/**
 * Fiado de cada pedido que cumple `where` a la fecha de corte. Solo lecturas.
 * `entregadoAt` de `EntregaExigible` se guarda sin zona (hora UTC): se lee tal cual como UTC.
 */
export async function leerFiadoAlCorte(db: Db, corte: Date, where: Prisma.PedidoWhereInput = {}): Promise<FiadoDePedidoAlCorte[]> {
  const pedidos = await db.pedido.findMany({ where, select: {
    id: true, fecha: true, createdAt: true, total: true, estadoEntrega: true, entregadoAt: true,
    entregasExigibles: { select: { entregadoAt: true, valorEntregado: true } },
    pagos: { select: { monto: true, createdAt: true, ocurridoAt: true } },
    reduccionesComerciales: { where: { estado: 'APLICADA' }, select: { resueltoAt: true, totalAntes: true, totalDespues: true } },
    correccionesPrecio: { where: { estado: 'APLICADA' }, select: { resueltoAt: true, totalAntes: true, totalDespues: true } },
    ajustesCantidad: { select: { id: true } },
    // #1214: las líneas conservan su subtotal al anular; su suma es el total previo a la anulación.
    items: { select: { subtotal: true } },
    fiadoTraslado: { select: { createdAt: true } },
  } })
  if (pedidos.length === 0) return []
  const ids = pedidos.map(p => p.id)
  const [reversiones, historial, conciliaciones] = await Promise.all([
    db.receivableEntry.findMany({ where: { pedidoId: { in: ids }, tipo: 'REVERSION' }, select: { pedidoId: true, monto: true, createdAt: true } }),
    db.historial.findMany({ where: { entidad: 'Pedido', registroId: { in: ids }, accion: 'UPDATE',
      OR: [{ datos: { contains: '"estado":"ANULADO"' } }, { datos: { contains: '"estado":"CANCELADO"' } }] },
    select: { registroId: true, fecha: true, datos: true } }),
    db.fiadoConciliacion.findMany({
      where: { OR: [{ facturaOrigen: { pedidoId: { in: ids } } }, { facturaDestino: { pedidoId: { in: ids } } }] },
      select: { monto: true, fechaRecepcionR2: true, facturaOrigen: { select: { pedidoId: true } }, facturaDestino: { select: { pedidoId: true } } },
    }),
  ])
  const entradas = new Map<string, { fecha: Date; centavos: number }[]>()
  const salidas = new Map<string, { fecha: Date; centavos: number }[]>()
  for (const c of conciliaciones) {
    const m = { fecha: c.fechaRecepcionR2, centavos: centavos(c.monto) }
    entradas.set(c.facturaDestino.pedidoId, [...(entradas.get(c.facturaDestino.pedidoId) ?? []), m])
    salidas.set(c.facturaOrigen.pedidoId, [...(salidas.get(c.facturaOrigen.pedidoId) ?? []), m])
  }
  const reversionesDe = new Map<string, { fecha: Date; centavos: number }[]>()
  for (const r of reversiones) {
    if (r.pedidoId === null) continue
    const lista = reversionesDe.get(r.pedidoId) ?? []
    lista.push({ fecha: r.createdAt, centavos: centavos(r.monto) })
    reversionesDe.set(r.pedidoId, lista)
  }
  const historialDe = new Map<string, { fecha: Date; datos: string }[]>()
  for (const h of historial) {
    const lista = historialDe.get(h.registroId) ?? []
    lista.push({ fecha: h.fecha, datos: h.datos })
    historialDe.set(h.registroId, lista)
  }

  return pedidos.map(p => {
    const cambios = [...p.reduccionesComerciales, ...p.correccionesPrecio].flatMap(c =>
      c.resueltoAt && c.totalAntes !== null && c.totalDespues !== null
        ? [{ fecha: c.resueltoAt, antesCentavos: centavos(c.totalAntes), despuesCentavos: centavos(c.totalDespues) }] : [])
    const entrada: PedidoParaFiadoAlCorte = {
      id: p.id, creadoAt: p.createdAt, totalCentavos: centavos(p.total), estadoEntrega: p.estadoEntrega, entregadoAt: p.entregadoAt,
      anuladoAt: fechaDeAnulacion(historialDe.get(p.id) ?? []), cambiosDeTotal: cambios,
      totalPrevioAnulacionCentavos: totalPrevioAnulacion(p.items),
      hechosDeEntrega: p.entregasExigibles.map(h => ({ entregadoAt: h.entregadoAt, valorCentavos: centavos(h.valorEntregado) })),
      pagos: p.pagos.map(g => ({ fecha: g.ocurridoAt ?? g.createdAt, centavos: centavos(g.monto) })),
      reversiones: reversionesDe.get(p.id) ?? [],
      conciliacionesEntrada: entradas.get(p.id) ?? [], conciliacionesSalida: salidas.get(p.id) ?? [],
      tieneAjusteDeCantidad: p.ajustesCantidad.length > 0,
      trasladadoAt: p.fiadoTraslado?.createdAt ?? null,
    }
    return calcularFiadoAlCorte(entrada, corte)
  })
}
