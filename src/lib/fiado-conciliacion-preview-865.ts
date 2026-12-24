import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import { clienteIdDeLectura } from './clientes-unificacion'
import { leerExigibles } from './entregas-exigibles-db'
import { acreditarCajaPago865, leerNexoPagoFifo865 } from './fiado-conciliacion-historica-db'
import { proponerConciliacion865, type EntradaPropuestaConciliacion865, type FacturaConciliacion865 } from './fiado-conciliacion-propuesta-865'

/** Solo hechos revisados por el servidor. No es un schema de request, ni
 * otorga autoridad para escribir. La intención y el recibo no registrado
 * requieren soportes propios; no se infieren de la lectura FIFO. */
export interface SolicitudPreviewConciliacion865 {
  clienteId: string
  pagoR2Id: string
  facturaDestinoId: string
  reciboR1: EntradaPropuestaConciliacion865['reciboR1']
  fechaR1: string
  intencionR2: EntradaPropuestaConciliacion865['reciboR2']['intencion']
}

type Preview865 =
  | { estado: 'REQUIERE_REVISION'; motivo: string }
  | { estado: 'PREVIEW'; version: string; titular: string; entrada: EntradaPropuestaConciliacion865;
      propuesta: Exclude<ReturnType<typeof proponerConciliacion865>, { estado: 'REQUIERE_REVISION' }>;
      fechaR1: string; fechaR2: string }

const revisar = (motivo: string): Preview865 => ({ estado: 'REQUIERE_REVISION', motivo })
const cents = (n: Prisma.Decimal) => Math.round(Number(n) * 100)
export const huellaConciliacion865 = (obj: unknown) => createHash('sha256').update(JSON.stringify(obj, (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : value)).digest('hex')
const facturaSelect = {
  id: true, pedidoId: true, clienteId: true, negocioId: true, total: true, montoPagado: true, saldo: true, estado: true,
  updatedAt: true, pedido: { select: {
    id: true, clienteId: true, negocioId: true, total: true, totalPagado: true, saldo: true, totalTrasladado: true,
    estadoEntrega: true, updatedAt: true,
  } },
} satisfies Prisma.FacturaSelect

/** Se usa bajo la misma fotografía (preview) o misma tx serializable y
 * locks CARTERA/PEDIDO (futura confirmación), nunca mezclando lecturas. */
export async function prepararPropuestaConciliacion865(
  tx: Prisma.TransactionClient, solicitud: SolicitudPreviewConciliacion865,
): Promise<Preview865> {
  const fechaR1 = new Date(solicitud.fechaR1)
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(solicitud.fechaR1) || !Number.isFinite(fechaR1.getTime()) || fechaR1.getTime() > Date.now()) return revisar('EVIDENCIA_INSUFICIENTE')
  const titular = await clienteIdDeLectura(tx, solicitud.clienteId)
  const pago = await tx.pago.findFirst({
    where: { id: solicitud.pagoR2Id, pedido: { clienteId: titular } },
    select: { id: true, pedidoId: true, metodo: true, monto: true, recibidoPorId: true, createdAt: true, ocurridoAt: true,
      regularizacionId: true, confirmacion: true, confirmadoPorId: true, confirmadoAt: true,
      correcciones: { select: { id: true, montoRevertido: true }, orderBy: { id: 'asc' } },
      abonoEspejo: { select: { id: true, correcciones: { select: { id: true, montoRevertido: true }, orderBy: { id: 'asc' } } } },
      pedido: { select: { factura: { select: { id: true } } } },
    },
  })
  if (!pago || pago.regularizacionId || !pago.pedido.factura) return revisar('EVIDENCIA_INSUFICIENTE')
  const fa = pago.pedido.factura.id
  const fb = solicitud.facturaDestinoId
  const facturas = await tx.factura.findMany({ where: { id: { in: [fa, fb] }, clienteId: titular }, select: facturaSelect })
  const a = facturas.find(f => f.id === fa), b = facturas.find(f => f.id === fb)
  if (!a || !b) return revisar('IDENTIDAD_INCONSISTENTE')
  const coherente = (f: typeof a): boolean =>
    f.clienteId === f.pedido.clienteId && f.negocioId === f.pedido.negocioId &&
    cents(f.total) === cents(f.pedido.total) && cents(f.montoPagado) === cents(f.pedido.totalPagado) &&
    cents(f.saldo) === cents(f.pedido.saldo) &&
    !['ANULADO', 'CANCELADO'].includes(f.pedido.estadoEntrega) && f.estado !== 'ANULADA'
  if (!coherente(a) || !coherente(b)) return revisar('FACTURA_INCONSISTENTE')
  if (a.pedido.estadoEntrega !== 'ENTREGADO' || b.pedido.estadoEntrega !== 'ENTREGADO') return revisar('ENTREGA_PENDIENTE')
  // Primera propuesta inequívoca: si hay otro acto sobre los mismos recibos,
  // facturas o caso, no adivinar remanentes ni fusionar expedientes.
  const consumidos = await tx.fiadoConciliacion.count({ where: { OR: [
    { pagoR2Id: pago.id }, { reciboR1Clave: solicitud.reciboR1.reciboId },
    { facturaOrigenId: { in: [fa, fb] } }, { facturaDestinoId: { in: [fa, fb] } },
  ] } })
  const reconocidoAntes = await tx.pago.count({ where: { offlineId: { in: [
    solicitud.reciboR1.reciboId, `conciliacion865:r1:${solicitud.reciboR1.reciboId}`,
  ] } } })
  if (consumidos || reconocidoAntes) return revisar('RECIBO_REUTILIZADO')
  const casos = await tx.responsibilityCase.findMany({
    where: { tipo: 'FALTANTE_CAJA', pedidoId: a.pedidoId }, select: { id: true, estado: true },
  })
  if (casos.length) return revisar('CASO_EXISTENTE')
  // Los excedentes históricos no necesariamente identifican cuál Pago
  // financiaron. No reutilizar ese dinero por coincidencia de saldo.
  if (await tx.pedidoSaldoFavorMovimiento.count({ where: { pedidoId: a.pedidoId } })) return revisar('REQUIERE_TRAZAR_EXCEDENTE')
  const correcciones = [...pago.correcciones, ...(pago.abonoEspejo?.correcciones ?? [])]
  const disponible = cents(pago.monto) - correcciones.reduce((s,c) => s + cents(c.montoRevertido), 0)
  if (disponible <= 0) return revisar('RECIBO_REUTILIZADO')
  const nexo = await leerNexoPagoFifo865(tx, titular, pago.id)
  if (nexo.estado !== 'ACREDITADO') return revisar('TRAZA_INCONSISTENTE')
  const exigibles = await leerExigibles(tx, { id: { in: [a.pedidoId,b.pedidoId] } })
  const solape = Math.min(disponible, solicitud.reciboR1.montoCentavos,
    a.id === b.id ? disponible : Math.round((exigibles.get(b.pedidoId) ?? 0) * 100))
  if (solape <= 0) return revisar('MONTO_SIN_SOLAPE')
  const caja = await acreditarCajaPago865(tx, titular, pago.id, solape)
  if (caja.confirmacionCaja !== 'CONFIRMADA') return revisar('EVIDENCIA_INSUFICIENTE')
  const snapshot = (f: typeof a): FacturaConciliacion865 => ({
    facturaId: f.id, pedidoId: f.pedidoId, clienteId: f.clienteId, negocioId: f.negocioId, totalCentavos: cents(f.total),
    pagadoCentavos: cents(f.montoPagado), saldoCentavos: cents(f.saldo), exigibleCentavos: Math.round((exigibles.get(f.pedidoId) ?? 0) * 100),
    trasladadoCentavos: cents(f.pedido.totalTrasladado), vigente: true,
  })
  const entrada: EntradaPropuestaConciliacion865 = {
    facturaA: snapshot(a), facturaDestino: snapshot(b), reciboR1: solicitud.reciboR1,
    reciboR2: { reciboId: `Pago:${pago.id}`, pagoId: pago.id, facturaAplicadaId: a.id, pedidoAplicadoId: a.pedidoId,
      receptorId: pago.recibidoPorId, metodo: pago.metodo, montoAplicadoCentavos: cents(pago.monto), disponibleCentavos: disponible,
      confirmacionCaja: caja.confirmacionCaja, evidenciaCajaRef: caja.evidenciaCajaRef, vinculoTraza: nexo.vinculo, intencion: solicitud.intencionR2 },
    traza: nexo.traza,
  }
  const propuesta = proponerConciliacion865(entrada)
  if (propuesta.estado === 'REQUIERE_REVISION') return propuesta
  const fechaR2 = (pago.ocurridoAt ?? pago.createdAt).toISOString()
  if (fechaR1.getTime() > Date.parse(fechaR2)) return revisar('TRAZA_INCONSISTENTE')
  const version = huellaConciliacion865({ solicitud, titular, entrada, propuesta, fechaR1: fechaR1.toISOString(), fechaR2,
    actualizaciones: [a.updatedAt, a.pedido.updatedAt, b.updatedAt, b.pedido.updatedAt],
    correcciones, pago: { confirmacion: pago.confirmacion, confirmadoPorId: pago.confirmadoPorId, confirmadoAt: pago.confirmadoAt } })
  return { estado: 'PREVIEW', version, titular, entrada, propuesta, fechaR1: fechaR1.toISOString(), fechaR2 }
}

export async function leerPreviewConciliacion865(
  db: Pick<PrismaClient, '$transaction'>, solicitud: SolicitudPreviewConciliacion865,
): Promise<Preview865> {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    return prepararPropuestaConciliacion865(tx, solicitud)
  }, { isolationLevel: 'RepeatableRead' })
}
