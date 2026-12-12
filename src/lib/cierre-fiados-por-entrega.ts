import type { Prisma } from '@prisma/client'
import { listarFiadosDelDia } from './cierre-desglose-cobros'
import { exigiblesActivos } from './exigibles-flag'
import { calcularExigibleVigente, type PedidoExigible } from './entregas-exigibles'

type Hecho = PedidoExigible['entregasExigibles'][number] & { entregadoAt: Date }
type Rango = { gte: Date; lt: Date }
type PedidoConEntrega = Omit<PedidoExigible, 'entregasExigibles'> & {
  entregadoAt: Date | null
  entregasExigibles: Hecho[]
}
const centavos = (valor: number) => Math.round(valor * 100)

/** Separa la deuda de lo entregado en la jornada del saldo ya exigible antes de ella. */
export function saldoDeEntregasDelDia(pedido: PedidoConEntrega, rango: Rango): number {
  if (['ANULADO', 'CANCELADO'].includes(pedido.estadoEntrega)) return 0
  const anteriores = pedido.entregasExigibles.filter(e => e.entregadoAt < rango.gte)
  const hastaFinDelDia = pedido.entregasExigibles.filter(e => e.entregadoAt < rango.lt)
  const terminoEnRango = Boolean(pedido.entregadoAt && pedido.entregadoAt >= rango.gte && pedido.entregadoAt < rango.lt)
  if (!terminoEnRango && hastaFinDelDia.length === anteriores.length) return 0

  // La entrega completa con fecha conocida permite el respaldo legado, también en punto.
  // En los parciales se usa solo mercancía registrada, al precio comercial vigente.
  const alFin = calcularExigibleVigente({
    ...pedido, entregasExigibles: hastaFinDelDia,
    estadoEntrega: terminoEnRango ? pedido.estadoEntrega : 'PENDIENTE',
  })
  const previo = calcularExigibleVigente({
    ...pedido, entregasExigibles: anteriores, estadoEntrega: 'PENDIENTE',
  })
  return Math.max(0, centavos(alFin) - centavos(previo)) / 100
}

export async function leerFiadosDeEntregasDelDia(db: Pick<Prisma.TransactionClient, 'pedido'>, rango: Rango) {
  const activos = exigiblesActivos()
  const pedidos = await db.pedido.findMany({
    where: {
      estado: { notIn: ['ANULADO', 'CANCELADO'] },
      estadoEntrega: { notIn: ['ANULADO', 'CANCELADO'] },
      OR: [
        { entregadoAt: rango },
        ...(activos ? [{ entregasExigibles: { some: { entregadoAt: rango } } }] : []),
      ],
    },
    select: {
      id: true, numero: true, clienteId: true, negocioId: true, total: true, totalPagado: true,
      saldo: true, estadoEntrega: true, entregadoAt: true, promesaPagoFecha: true,
      cliente: { select: { nombre: true, apellido: true } },
      negocio: { select: { nombre: true } },
      items: { orderBy: { id: 'asc' }, select: { producto: true, cantEntrega: true, precio: true } },
      ...(activos ? { entregasExigibles: { select: { entregadoAt: true, valorEntregado: true, lineas: true } } } : {}),
    },
  })
  return listarFiadosDelDia(pedidos.map(p => {
    const hechos = 'entregasExigibles' in p && Array.isArray(p.entregasExigibles)
      ? p.entregasExigibles as Hecho[] : []
    return { ...p, exigible: saldoDeEntregasDelDia({ ...p, entregasExigibles: hechos }, rango) }
  }))
}
