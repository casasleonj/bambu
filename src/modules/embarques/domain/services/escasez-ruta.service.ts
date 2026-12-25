import { Prisma } from '@prisma/client'
import { emptyStock, type StockSnapshot } from '@/lib/embarque-capacidad'
import { PRODUCTOS_DISPONIBILIDAD } from './disponibilidad-fisica.service'
import { elegiblesEscasez, sugerirCandidatoEscasez, type CandidatoEscasez } from './elegibilidad-reasignacion.service'
import { CompromisoFisicoError } from './compromiso-fisico.service'
import { logAudit } from '@/lib/audit'

function ordenDeRuta(raw: Prisma.JsonValue, id: string): number | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const ids = raw.pedidoIds
  if (!Array.isArray(ids)) return null
  const index = ids.indexOf(id)
  return index < 0 ? null : index
}

export const deficitExtra = (disponible: StockSnapshot, items: readonly { producto: string; cantidad: number }[]): StockSnapshot => {
  const deficit = emptyStock()
  for (const producto of PRODUCTOS_DISPONIBILIDAD) {
    const solicitado = items.filter(i => i.producto === producto).reduce((t, i) => t + i.cantidad, 0)
    deficit[producto] = Math.max(0, solicitado - Math.max(0, disponible[producto]))
  }
  return deficit
}

/** Límite conservador: solo quitar un pedido íntegro si coincide exactamente
 * con el déficit, pues Pedido.embarqueId compromete el pedido completo.
 * Para otros vectores no se reduce la obligación ni se desasigna de más. */
export async function evaluarEscasezExacta(tx: Prisma.TransactionClient, input: {
  embarqueId: string; pedidoOrigenId: string; clienteOrigenId: string; deficit: StockSnapshot
}) {
  const e = await tx.embarque.findUniqueOrThrow({ where: { id: input.embarqueId }, select: {
    escasezClienteId: true, escasezNegocioId: true, ordenVisita: true,
  } })
  const pedidos = await tx.pedido.findMany({
    where: { embarqueId: input.embarqueId, id: { not: input.pedidoOrigenId }, estadoEntrega: 'EN_RUTA' },
    include: {
      items: true, _count: { select: { pagos: true, abonos: true } },
      cliente: { select: { nombre: true, protegerEntregaRuta: true } },
      negocio: { select: { nombre: true, clienteId: true, protegerEntregaRuta: true } },
      obligacion: { select: { id: true } },
    },
  })
  const candidatos: CandidatoEscasez[] = pedidos.filter(p =>
    !p.obligacion && !p.recogerBotellon && (!p.negocio || p.negocio.clienteId === p.clienteId) &&
    // No reasignar gratuitamente ni desproteger una recuperación pendiente.
    !p.recuperacionEscasezAt && !p.items.some(i => i.cantRegaloPedido > 0),
  ).map(p => {
    const pendiente = emptyStock()
    for (const i of p.items) {
      const producto = PRODUCTOS_DISPONIBILIDAD.find(prod => prod === i.producto)
      if (producto) pendiente[producto] += Math.max(0, i.cantPedido - i.cantEntrega)
    }
    return {
      id: p.id, clienteId: p.clienteId, negocioId: p.negocioId, embarqueId: p.embarqueId,
      protegidoTitular: p.cliente.protegerEntregaRuta, protegidoNegocio: p.negocio?.protegerEntregaRuta ?? false,
      tienePagoOAnticipo: p._count.pagos > 0 || p._count.abonos > 0 || Number(p.totalPagado) > 0 || Number(p.saldo) !== Number(p.total),
      tieneEntrega: Boolean(p.entregadoAt) || p.items.some(i => i.cantEntrega > 0 || i.cantRegaloEntrega > 0)
        || p.cPacaAguaEnt > 0 || p.cPacaHieloEnt > 0 || p.cBotellonFabEnt > 0 || p.cBotellonDomEnt > 0 || p.cBolsaAguaEnt > 0 || p.cBolsaHieloEnt > 0,
      estado: p.estadoEntrega, pendiente, ordenVisita: ordenDeRuta(e.ordenVisita, p.id),
    }
  })
  const exactos = elegiblesEscasez({ ...input, candidatos }).filter(c =>
    PRODUCTOS_DISPONIBILIDAD.every(prod => c.pendiente[prod] === input.deficit[prod]) &&
    (!e.escasezClienteId || (c.clienteId === e.escasezClienteId && c.negocioId === e.escasezNegocioId)))
  const sugerido = sugerirCandidatoEscasez(exactos)
  return { exactos, sugerido: sugerido?.id ?? null, opciones: exactos.map(c => {
    const p = pedidos.find(p => p.id === c.id)!
    return { id: c.id, numero: p.numero, nombre: p.negocio?.nombre ?? p.cliente.nombre }
  }) }
}

/** Caller YA adquirió PEDIDO (origen y candidato, en orden estable) y CARGA.
 * Filas de titular/negocio bloqueadas hasta commit para que un administrador
 * no pueda protegerlo entre la lectura y la reasignación. */
export async function aplicarEscasezExacta(tx: Prisma.TransactionClient, input: {
  embarqueId: string; pedidoOrigenId: string; clienteOrigenId: string; deficit: StockSnapshot; candidatoId: string; actorId: string
}) {
  const previo = await tx.pedido.findUnique({ where: { id: input.candidatoId }, select: { clienteId: true, negocioId: true } })
  if (!previo) throw new CompromisoFisicoError('DISPONIBILIDAD_INSUFICIENTE', 'El pedido ya no está disponible para recuperación.')
  await tx.$queryRaw`SELECT id FROM "Cliente" WHERE id = ${previo.clienteId} FOR UPDATE`
  if (previo.negocioId) await tx.$queryRaw`SELECT id FROM "Negocio" WHERE id = ${previo.negocioId} FOR UPDATE`
  const { exactos } = await evaluarEscasezExacta(tx, input)
  const candidato = exactos.find(c => c.id === input.candidatoId)
  if (!candidato) throw new CompromisoFisicoError('DISPONIBILIDAD_INSUFICIENTE', 'Ya no hay un pedido recuperable elegible que cubra solo lo faltante. No prometas esta entrega.')
  await tx.embarque.update({ where: { id: input.embarqueId }, data: {
    escasezClienteId: candidato.clienteId, escasezNegocioId: candidato.negocioId,
    // No guiar el vehículo a una entrega que acaba de soltar.
    ordenVisita: Prisma.DbNull, optimizadoEn: null,
  } })
  await tx.pedido.update({ where: { id: candidato.id }, data: {
    embarqueId: null, estado: 'PENDIENTE', estadoEntrega: 'PENDIENTE', recuperacionEscasezAt: new Date(),
  } })
  await logAudit({ entidad: 'Pedido', registroId: candidato.id, accion: 'UPDATE', usuarioId: input.actorId,
    datos: { accion: 'REASIGNACION_ESCASEZ_RUTA_452', embarqueId: input.embarqueId, pedidoSolicitanteId: input.pedidoOrigenId,
      clienteId: candidato.clienteId, negocioId: candidato.negocioId, deficit: input.deficit, sinCambioEconomico: true,
      // Declaraciones operativas exigidas por el contrato de entrada. No
      // representan una aprobación individual ni evidencia de carga física.
      recargaNoViableDeclarada: true, otraFechaNoAceptadaDeclarada: true } }, tx)
}
