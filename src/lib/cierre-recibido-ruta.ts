/**
 * #1224: lo que el repartidor ya recibió en la calle durante una misión, para el cierre del embarque.
 *
 * La caja del servidor (`coleccionarPagosDeMision`) suma todo lo capturado en el embarque: los `Pago` con
 * `embarqueId` (de pedidos no anulados) y los `IngresoSaldoFavor` con `embarqueId` (el sobrante que quedó a favor del
 * cliente). Esta lectura da lo mismo, pero repartido por la entrega que lo originó, para que el panel de cada pedido
 * diga «Juan ya recibió $X en la calle por esta entrega. Se abonaron a #1001» y para que «Debe entregar» en pantalla
 * sea igual a la caja.
 *
 * Atribución (una sola por fila, nunca dos):
 *  - Un abono del reparto lleva el `offlineId` de la entrega (= `Pedido.entregaOfflineId`) → cuenta en esa entrega,
 *    aunque haya pagado un pedido viejo.
 *  - Un pago sin esa clave cuenta en su propio pedido si está en el embarque.
 *  - Lo que no se puede atribuir (por ejemplo, de un pedido que ya salió del embarque) queda en `sinPedido`: sigue
 *    contando para la caja.
 */
import type { Prisma } from '@prisma/client'
import { filtroPagosCapturadosMision } from './pagos-captura-mision'

export interface AbonoEnRuta { pedidoId: string; numero: number; monto: number }

export interface RecibidoEnRuta {
  /** Todo lo que recibió por esta entrega (pedido de hoy + abonos a otros pedidos + saldo a favor). */
  total: number
  efectivo: number
  /** Parte que pagó el propio pedido. */
  alPedido: number
  /** Partes que pagaron otros pedidos del cliente (fiados), del más antiguo al más nuevo. */
  abonos: AbonoEnRuta[]
  /** Lo que sobró y quedó a favor del cliente. */
  saldoFavor: number
}

export interface RecibidoMision {
  porPedido: Record<string, RecibidoEnRuta>
  /** Lo capturado en la misión que no se pudo atribuir a un pedido del embarque. */
  sinPedido: { total: number; efectivo: number }
  /** Total por medio de pago (igual a la caja del servidor antes de los cobros nuevos del cierre). */
  porMetodo: Record<string, number>
}

type Db = Pick<Prisma.TransactionClient, 'pago' | 'ingresoSaldoFavor'>

const vacio = (): RecibidoEnRuta => ({ total: 0, efectivo: 0, alPedido: 0, abonos: [], saldoFavor: 0 })
const centavos = (v: unknown): number => Math.round(Number(v) * 100)

export async function leerRecibidoMision(
  db: Db,
  embarqueId: string,
  pedidos: Array<{ id: string; entregaOfflineId: string | null }>,
): Promise<RecibidoMision> {
  const [pagos, sobrantes] = await Promise.all([
    db.pago.findMany({
      where: filtroPagosCapturadosMision(embarqueId),
      select: { pedidoId: true, metodo: true, monto: true, offlineId: true, pedido: { select: { numero: true, fecha: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    db.ingresoSaldoFavor.findMany({ where: { embarqueId }, select: { metodo: true, monto: true, offlineId: true } }),
  ])

  const enEmbarque = new Set(pedidos.map((p) => p.id))
  const porEntrega = new Map<string, string>()
  for (const p of pedidos) if (p.entregaOfflineId) porEntrega.set(p.entregaOfflineId, p.id)

  // En centavos mientras se suma.
  const acc = new Map<string, { total: number; efectivo: number; alPedido: number; saldoFavor: number;
    abonos: Map<string, { numero: number; fecha: number; monto: number }> }>()
  const de = (id: string) => {
    let a = acc.get(id)
    if (!a) { a = { total: 0, efectivo: 0, alPedido: 0, saldoFavor: 0, abonos: new Map() }; acc.set(id, a) }
    return a
  }
  const sinPedido = { total: 0, efectivo: 0 }
  const porMetodo: Record<string, number> = {}

  for (const pg of pagos) {
    const monto = centavos(pg.monto)
    porMetodo[pg.metodo] = (porMetodo[pg.metodo] ?? 0) + monto
    const entrega = pg.offlineId ? porEntrega.get(pg.offlineId) : undefined
    const dueno = entrega ?? (enEmbarque.has(pg.pedidoId) ? pg.pedidoId : undefined)
    if (!dueno) {
      sinPedido.total += monto
      if (pg.metodo === 'EFECTIVO') sinPedido.efectivo += monto
      continue
    }
    const a = de(dueno)
    a.total += monto
    if (pg.metodo === 'EFECTIVO') a.efectivo += monto
    if (pg.pedidoId === dueno) a.alPedido += monto
    else {
      const prev = a.abonos.get(pg.pedidoId)
      a.abonos.set(pg.pedidoId, { numero: pg.pedido.numero, fecha: pg.pedido.fecha.getTime(),
        monto: (prev?.monto ?? 0) + monto })
    }
  }

  for (const s of sobrantes) {
    const monto = centavos(s.monto)
    porMetodo[s.metodo] = (porMetodo[s.metodo] ?? 0) + monto
    const dueno = s.offlineId ? porEntrega.get(s.offlineId) : undefined
    if (!dueno) {
      sinPedido.total += monto
      if (s.metodo === 'EFECTIVO') sinPedido.efectivo += monto
      continue
    }
    const a = de(dueno)
    a.total += monto
    a.saldoFavor += monto
    if (s.metodo === 'EFECTIVO') a.efectivo += monto
  }

  const porPedido: Record<string, RecibidoEnRuta> = {}
  for (const [id, a] of acc) {
    porPedido[id] = {
      ...vacio(),
      total: a.total / 100,
      efectivo: a.efectivo / 100,
      alPedido: a.alPedido / 100,
      saldoFavor: a.saldoFavor / 100,
      abonos: [...a.abonos.entries()]
        .sort(([, x], [, y]) => x.fecha - y.fecha || x.numero - y.numero)
        .map(([pedidoId, x]) => ({ pedidoId, numero: x.numero, monto: x.monto / 100 })),
    }
  }
  for (const k of Object.keys(porMetodo)) porMetodo[k] = porMetodo[k] / 100
  return { porPedido, sinPedido: { total: sinPedido.total / 100, efectivo: sinPedido.efectivo / 100 }, porMetodo }
}
