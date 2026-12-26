import { createHash } from 'crypto'
import type { Prisma } from '@prisma/client'
import { comisionRepartidoresDelDia, type TxComision } from '@/lib/comision-repartidor'
import { leerEntregasConsulta } from '@/lib/entregas-consulta'
import { nominaQueCubre } from '@/lib/nomina-cobertura'
import { startOfDayBogota } from '@/lib/dates'
import { dayInBogota } from '@/lib/date-helpers'

/**
 * #1029 HU-05: qué afecta anular un pedido entregado, antes de hacerlo.
 *
 * - Días ya cerrados donde quedó su entrega: el cierre guardado no cambia (#796); la anulación pide ADMIN y motivo.
 * - Comisión de repartidor: se compara la comisión de cada día afectado con el pedido vigente y simulado anulado
 *   (mismo cálculo que cierre y nómina, sin escribir nada). Si baja, el ADMIN decide si le corresponde.
 * - Lo ya pagado que deja de corresponder (por caja o por nómina) es el sobrepago incremental del día:
 *   max(0, pagado − después) − max(0, pagado − antes). Nunca se descuenta solo: queda «por revisar».
 */

export type TxAnulacion = TxComision & Pick<Prisma.TransactionClient, 'pagoComisionRepartidor' | 'nomina' | 'cierreDia'>

export type DecisionComision = 'CONSERVA' | 'NO_CORRESPONDE'

export interface ImpactoComisionFila {
  trabajadorId: string
  nombre: string
  /** Día (Bogotá, YYYY-MM-DD) de la comisión afectada. */
  dia: string
  /** Comisión del día con el pedido vigente y si se anula sin comisión. */
  antes: number
  despues: number
  /** Lo que baja la comisión del día: antes − después. */
  comision: number
  pagadoCaja: number
  /** El día ya está dentro de una nómina (no anulada) del trabajador: esa comisión se liquidó por la nómina. */
  enNomina: boolean
  /** Pendiente de pagar del día antes y después (solo cuando no hay nómina). */
  pendienteAntes: number
  pendienteDespues: number
  /** Lo ya pagado que deja de corresponder si «No le corresponde». */
  sobrepago: number
}

export interface EvaluacionAnulacion {
  /** Pedidos que quedarían ANULADOS (raíz y descendientes entregados). */
  pedidoIds: string[]
  diasCerrados: string[]
  comision: ImpactoComisionFila[]
  /** Huella del impacto revisado: si cambia al confirmar, se pide revisar de nuevo. */
  token: string
  requiereRevision: boolean
}

const centavos = (n: number) => Math.round(n * 100)
const pesos = (c: number) => c / 100

/** Raíz y descendientes (`pedidoOrigenId`, #367) que la cascada ANULARÍA: los ENTREGADOS. */
export async function pedidosQueSeAnularian(tx: Pick<Prisma.TransactionClient, 'pedido'>, raizId: string): Promise<string[]> {
  const raiz = await tx.pedido.findUnique({ where: { id: raizId }, select: { id: true, estadoEntrega: true } })
  if (!raiz) return []
  const ids = raiz.estadoEntrega === 'ENTREGADO' ? [raiz.id] : []
  const visitados = new Set<string>([raiz.id])
  const pendientes = [raiz.id]
  while (pendientes.length) {
    const padre = pendientes.shift() as string
    const hijos = await tx.pedido.findMany({ where: { pedidoOrigenId: padre }, select: { id: true, estadoEntrega: true }, orderBy: { id: 'asc' } })
    for (const h of hijos) {
      if (visitados.has(h.id)) continue
      visitados.add(h.id)
      pendientes.push(h.id)
      if (h.estadoEntrega === 'ENTREGADO') ids.push(h.id)
    }
  }
  return ids
}

/** Días (Bogotá) donde estos pedidos tienen entregas y días de los embarques que las atribuyen. */
async function diasDeLosPedidos(tx: TxAnulacion, ids: string[]): Promise<{ entrega: Set<string>; comision: Set<string> }> {
  const entrega = new Set<string>(), comision = new Set<string>()
  if (!ids.length) return { entrega, comision }
  const [pedidos, eventos, misiones] = await Promise.all([
    tx.pedido.findMany({ where: { id: { in: ids } }, select: { entregadoAt: true, embarqueId: true, embarqueOrigenId: true } }),
    leerEntregasConsulta(tx, { ids }),
    tx.embarque.findMany({
      where: { movimientos: { some: { OR: ids.map(id => ({ metadata: { path: ['pedidoId'], equals: id } })) } } },
      select: { fecha: true },
    }),
  ])
  for (const p of pedidos) if (p.entregadoAt) entrega.add(dayInBogota(p.entregadoAt))
  for (const e of eventos) entrega.add(dayInBogota(e.fecha))
  const embarqueIds = [...new Set(pedidos.flatMap(p => [p.embarqueId, p.embarqueOrigenId]).filter((x): x is string => !!x))]
  const asignados = embarqueIds.length ? await tx.embarque.findMany({ where: { id: { in: embarqueIds } }, select: { fecha: true } }) : []
  for (const d of entrega) comision.add(d)
  for (const e of [...misiones, ...asignados]) comision.add(dayInBogota(e.fecha))
  return { entrega, comision }
}

async function pagadoRepartoDelDia(tx: TxAnulacion, trabajadorId: string, dia: string): Promise<number> {
  const agg = await tx.pagoComisionRepartidor.aggregate({ where: { trabajadorId, fecha: startOfDayBogota(dia), concepto: 'REPARTO' }, _sum: { monto: true } })
  return Number(agg._sum.monto ?? 0)
}

/** Impacto de anular estos pedidos (vista previa y revalidación dentro de la misma transacción). */
export async function evaluarAnulacion(tx: TxAnulacion, raizId: string): Promise<EvaluacionAnulacion> {
  const pedidoIds = await pedidosQueSeAnularian(tx, raizId)
  const { entrega, comision: diasComision } = await diasDeLosPedidos(tx, pedidoIds)

  const diasEntrega = [...entrega].sort()
  const cerrados = diasEntrega.length
    ? await tx.cierreDia.findMany({ where: { fecha: { in: diasEntrega.map(d => startOfDayBogota(d)) } }, select: { fecha: true } })
    : []
  const diasCerrados = [...new Set(cerrados.map(c => dayInBogota(c.fecha)))].sort()

  const invalidos = new Set(pedidoIds)
  const filas: ImpactoComisionFila[] = []
  for (const dia of [...diasComision].sort()) {
    const [antes, despues] = await Promise.all([
      comisionRepartidoresDelDia(tx, dia),
      comisionRepartidoresDelDia(tx, dia, { validez: { invalidos } }),
    ])
    const despuesPor = new Map(despues.map(f => [f.trabajadorId, f]))
    for (const a of antes) {
      const cAntes = centavos(a.total)
      const cDespues = centavos(despuesPor.get(a.trabajadorId)?.total ?? 0)
      if (cAntes <= cDespues) continue
      const [pagado, nomina] = await Promise.all([
        pagadoRepartoDelDia(tx, a.trabajadorId, dia),
        nominaQueCubre(tx, a.trabajadorId, startOfDayBogota(dia)),
      ])
      const cPagadoCaja = centavos(pagado)
      // La nómina liquidó la comisión del período al generarse: lo del día quedó pagado por completo.
      const cPagado = nomina ? Math.max(cPagadoCaja, cAntes) : cPagadoCaja
      const sobrepago = Math.max(0, cPagado - cDespues) - Math.max(0, cPagado - cAntes)
      filas.push({
        trabajadorId: a.trabajadorId, nombre: a.nombre, dia,
        antes: pesos(cAntes), despues: pesos(cDespues), comision: pesos(cAntes - cDespues),
        pagadoCaja: pesos(cPagadoCaja), enNomina: !!nomina,
        pendienteAntes: nomina ? 0 : pesos(Math.max(0, cAntes - cPagado)),
        pendienteDespues: nomina ? 0 : pesos(Math.max(0, cDespues - cPagado)),
        sobrepago: pesos(sobrepago),
      })
    }
  }
  filas.sort((x, y) => x.dia.localeCompare(y.dia) || x.nombre.localeCompare(y.nombre) || x.trabajadorId.localeCompare(y.trabajadorId))
  const token = createHash('sha256').update(JSON.stringify({ pedidoIds: [...pedidoIds].sort(), diasCerrados, filas })).digest('hex').slice(0, 24)
  return { pedidoIds, diasCerrados, comision: filas, token, requiereRevision: diasCerrados.length > 0 || filas.length > 0 }
}

export class AnulacionProtegidaError extends Error {
  constructor(public readonly code: 'REQUIERE_ADMIN' | 'REQUIERE_MOTIVO' | 'IMPACTO_SIN_REVISAR' | 'IMPACTO_CAMBIO' | 'REQUIERE_DECISION_COMISION', message: string) {
    super(message)
    this.name = 'AnulacionProtegidaError'
  }
}

/** Reglas de HU-05 sobre una evaluación ya hecha dentro de la transacción que anula. */
export function exigirReglasAnulacion(ev: EvaluacionAnulacion, entrada: { rol?: string; motivo?: string; token?: string; decision?: DecisionComision }): void {
  if (!ev.requiereRevision) return
  if (entrada.rol !== 'ADMIN') {
    throw new AnulacionProtegidaError('REQUIERE_ADMIN', ev.comision.length
      ? 'Este pedido le dio comisión a un repartidor. Solo un administrador puede anularlo y decidir si la comisión le corresponde.'
      : 'El día de la entrega ya está cerrado. Solo un administrador puede anular este pedido.')
  }
  if (!entrada.motivo?.trim()) throw new AnulacionProtegidaError('REQUIERE_MOTIVO', 'Indica el motivo de la anulación.')
  if (!entrada.token) throw new AnulacionProtegidaError('IMPACTO_SIN_REVISAR', 'Este pedido necesita que revises qué afecta la anulación. Ábrelo con conexión y anúlalo desde Pedidos.')
  if (entrada.token !== ev.token) throw new AnulacionProtegidaError('IMPACTO_CAMBIO', 'Algo cambió mientras revisabas (un pago, un cierre o una entrega). No se anuló nada. Revisa de nuevo antes de confirmar.')
  if (ev.comision.length && entrada.decision !== 'CONSERVA' && entrada.decision !== 'NO_CORRESPONDE') {
    throw new AnulacionProtegidaError('REQUIERE_DECISION_COMISION', 'Elige si la comisión le corresponde al repartidor.')
  }
}

/** Guarda la decisión y lo pagado que deja de corresponder, después de anular, en la misma transacción. */
export async function registrarDecisionAnulacion(
  tx: Pick<Prisma.TransactionClient, 'anulacionComision' | 'comisionPorRevisar'>,
  ev: EvaluacionAnulacion,
  entrada: { motivo: string; decision?: DecisionComision; actorId?: string },
): Promise<{ porRevisar: number }> {
  if (!ev.requiereRevision) return { porRevisar: 0 }
  const decision: DecisionComision = ev.comision.length ? (entrada.decision as DecisionComision) : 'NO_CORRESPONDE'
  const detalle = JSON.parse(JSON.stringify({ diasCerrados: ev.diasCerrados, comision: ev.comision, token: ev.token })) as Prisma.InputJsonValue
  for (const pedidoId of ev.pedidoIds) {
    await tx.anulacionComision.create({ data: {
      pedidoId, decision, motivo: entrada.motivo.trim().slice(0, 500), decididoPorId: entrada.actorId || null,
      diaCerrado: ev.diasCerrados.length > 0, detalle,
    } })
  }
  if (decision !== 'NO_CORRESPONDE') return { porRevisar: 0 }
  let porRevisar = 0
  const raiz = ev.pedidoIds[0]
  for (const f of ev.comision) {
    if (centavos(f.sobrepago) <= 0) continue
    await tx.comisionPorRevisar.create({ data: {
      trabajadorId: f.trabajadorId, pedidoId: raiz, dia: startOfDayBogota(f.dia), monto: f.sobrepago,
      origen: f.enNomina ? 'NOMINA' : 'CAJA', motivo: entrada.motivo.trim().slice(0, 500), anuladoPorId: entrada.actorId || null,
    } })
    porRevisar += centavos(f.sobrepago)
  }
  return { porRevisar: pesos(porRevisar) }
}
