import { Prisma, type PrismaClient } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import { clienteIdDeLectura, exigirClienteNoUnificado } from './clientes-unificacion'
import { huellaConciliacion865, prepararPropuestaConciliacion865, type SolicitudPreviewConciliacion865 } from './fiado-conciliacion-preview-865'
import { registrarReceivableEntry } from './receivable-entry'
import { calcularEstadoPago } from './pedido-utils'
import { fijarUsuarioDeCambio } from './usuario-transaccion'
import { logAudit } from './audit'
import { claveReciboHistorico865, referenciaSoportes865, type Soporte865 } from './fiado-conciliacion-soportes-865'

/** Comando interno. NO se expone al cliente hasta aprobar la superficie y
 * completar las guardas de operaciones posteriores. Los soportes R1 e
 * intención son hechos previamente verificados por el servidor/autoridad. */
export interface ConfirmacionConciliacion865 {
  solicitud: SolicitudPreviewConciliacion865
  version: string
  requestKey: string
  actorId: string
  autorizadoPorId: string
  autorizacionRef: string
  /** Solo el adaptador de revisión administrativa construye estos bytes. */
  soportes: Soporte865[]
}
const dinero = (n: number) => new Prisma.Decimal(n).div(100)
const identificador = (s: string) => typeof s === 'string' && s.trim().length > 0 && s.length <= 160

export async function confirmarConciliacion865(
  db: Pick<PrismaClient, '$transaction'>, input: ConfirmacionConciliacion865,
) {
  if (![input.requestKey, input.actorId, input.autorizadoPorId, input.autorizacionRef].every(identificador) ||
      !/^[0-9a-f]{64}$/.test(input.version) || !identificador(input.solicitud.reciboR1.reciboId))
    throw new Error('CONCILIACION_865_REQUEST_INVALIDO')
  const { soportes, ...acto } = input
  // El comando con efectos no admite conciliaciones sin los tres documentos.
  // La revisión humana sigue siendo la fuente de su significado.
  if (!Array.isArray(soportes)) throw new Error('CONCILIACION_865_SOPORTE_INVALIDO')
  const refs = referenciaSoportes865(soportes)
  const recibo = soportes.find(s => s.tipo === 'RECIBO_R1')!
  if (refs.r1 !== input.solicitud.reciboR1.evidenciaRef ||
      input.solicitud.reciboR1.reciboId !== claveReciboHistorico865(input.solicitud.reciboR1.receptorId, recibo.referencia) ||
      input.solicitud.intencionR2.estado !== 'ACREDITADA' ||
      refs.r2 !== input.solicitud.intencionR2.evidenciaRef) throw new Error('CONCILIACION_865_SOPORTE_INVALIDO')
  const manifiesto = soportes.map(({ tipo, sha256, mime, referencia }) => ({ tipo, sha256, mime, referencia }))
  const fingerprint = huellaConciliacion865({ ...acto, soportes: manifiesto })
  try {
    return await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '5000ms'`
      const actores = [...new Set([input.actorId,input.autorizadoPorId])]
      if (await tx.user.count({ where: { id: { in: actores }, activo: true, rol: 'ADMIN' } }) !== actores.length)
        throw new Error('CONCILIACION_865_SIN_AUTORIZACION')
      const dedup = async () => {
        const anterior = await tx.fiadoConciliacion.findUnique({ where: { requestKey: input.requestKey } })
        if (!anterior) return null
        if (anterior.fingerprint !== fingerprint) throw new Error('CONCILIACION_865_CONFLICTO')
        return { conciliacionId: anterior.id, casoId: anterior.casoId, montoCentavos: anterior.monto.mul(100).toNumber(), pendienteRevisionR1Centavos: anterior.pendienteRevisionR1.mul(100).toNumber(), pendienteRevisionR2Centavos: anterior.pendienteRevisionR2.mul(100).toNumber(), deduped: true, ingresoNuevoCentavos: 0 as const }
      }
      const previo = await dedup()
      if (previo) return previo
      const titular = await clienteIdDeLectura(tx, input.solicitud.clienteId)
      await acquireAdvisoryLockTx(tx, 'CARTERA', titular)
      const repetido = await dedup()
      if (repetido) return repetido
      await exigirClienteNoUnificado(tx, input.solicitud.clienteId)
      const pago = await tx.pago.findFirst({ where: { id: input.solicitud.pagoR2Id, pedido: { clienteId: titular } }, select: { pedidoId: true } })
      const factura = await tx.factura.findFirst({ where: { id: input.solicitud.facturaDestinoId, clienteId: titular }, select: { pedidoId: true } })
      if (!pago || !factura) throw new Error('CONCILIACION_865_VERSION_OBSOLETA')
      for (const pedidoId of [...new Set([pago.pedidoId, factura.pedidoId])].sort())
        await acquireAdvisoryLockTx(tx, 'PEDIDO', pedidoId)
      // Los locks asesores coordinan los escritores de cartera. Las filas también
      // quedan bloqueadas antes de leer la versión, aun frente a otro escritor
      // que no conozca el protocolo. Orden estable y lock_timeout acotado.
      const ids = [...new Set([pago.pedidoId, factura.pedidoId])].sort()
      await tx.$queryRaw`SELECT id FROM "Pedido" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM "Factura" WHERE "pedidoId" IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`
      const preview = await prepararPropuestaConciliacion865(tx, input.solicitud)
      if (preview.estado !== 'PREVIEW' || preview.version !== input.version)
        throw new Error('CONCILIACION_865_VERSION_OBSOLETA')
      // El duplicado necesita su propio contrato de crédito confirmado;
      // no se convierte en un pago de otra factura ni en saldo puente.
      if (preview.propuesta.estado !== 'PROPUESTA_DISTINTA') throw new Error('CONCILIACION_865_DUPLICADO_REQUIERE_REVISION')
      const { facturaA: a, facturaDestino: b, reciboR1: r1, reciboR2: r2 } = preview.entrada
      const m = preview.propuesta.montoCentavos
      const receptor = await tx.trabajador.findUnique({ where: { id: r1.receptorId }, select: { id: true } })
      if (!receptor || r2.intencion.estado !== 'ACREDITADA' || r2.vinculoTraza.estado !== 'ACREDITADO')
        throw new Error('CONCILIACION_865_VERSION_OBSOLETA')
      await fijarUsuarioDeCambio(tx, input.actorId)
      const lote = await tx.regularizacion.create({ data: {
        lote: `conciliacion865:${input.requestKey}`,
        motivo: 'Reconocimiento de recibo histórico acreditado, sin ingreso en caja',
        evidencia: JSON.stringify({ tipo: 'REVISION_ADMINISTRATIVA', soportes: manifiesto,
          declara: 'Documentos R1 y revisión de caja, intención R2 revisados por ADMIN; no constituye autorización de cargo' }),
        ejecutadoPorId: input.actorId, autorizadoPorId: input.autorizadoPorId, simulacionHash: preview.version,
      } })
      const reconocido = await tx.pago.create({ data: {
        pedidoId: a.pedidoId, monto: dinero(m), metodo: r1.metodo, recibidoPorId: r1.receptorId,
        ocurridoAt: new Date(preview.fechaR1), regularizacionId: lote.id, confirmacion: 'CONFIRMADO',
        confirmadoPorId: input.autorizadoPorId, confirmadoAt: new Date(), offlineId: `conciliacion865:r1:${r1.reciboId}`,
      } })
      const caso = await tx.responsibilityCase.create({ data: {
        tipo: 'FALTANTE_CAJA', descripcion: 'Recibo histórico acreditado no entregado a caja. Faltante por revisar; no es deuda autorizada.',
        estado: 'ABIERTA', montoEstimado: dinero(m), clienteId: titular, pedidoId: a.pedidoId, trabajadorId: r1.receptorId,
        offlineId: `conciliacion865:caso:${input.requestKey}`,
      } })
      const evento = await tx.fiadoConciliacion.create({ data: {
        pagoR1Id: reconocido.id, pagoR2Id: r2.pagoId, facturaOrigenId: a.facturaId, facturaDestinoId: b.facturaId,
        casoId: caso.id, auditoriaR2Id: r2.vinculoTraza.auditoriaId, actorId: input.actorId, autorizadoPorId: input.autorizadoPorId,
        clienteIdEnActo: titular, negocioIdEnActo: a.negocioId, reciboR1Clave: r1.reciboId, evidenciaR1Ref: r1.evidenciaRef,
        evidenciaIntencionR2Ref: r2.intencion.evidenciaRef, evidenciaCajaR2Ref: r2.evidenciaCajaRef,
        autorizacionRef: input.autorizacionRef, requestKey: input.requestKey, fingerprint, previewVersion: preview.version,
        monto: dinero(m), pendienteRevisionR1: dinero(preview.propuesta.pendienteRevisionR1Centavos), pendienteRevisionR2: dinero(preview.propuesta.pendienteRevisionR2Centavos), fechaRecepcionR2: new Date(preview.fechaR2),
      } })
      // Los tres soportes, el evento y el efecto monetario comparten commit.
      // La UNIQUE parcial del R1 evita el mismo archivo reconocido en otra ocasión.
      await tx.fiadoConciliacionSoporte.createMany({ data: soportes.map(soporte => ({
        conciliacionId: evento.id, ...soporte,
      })) })
      // A conserva su saldo: R1 reconocido + R2 reaplicado se compensan.
      // B recibe solo la asignación, sin crear Pago/Abono de caja.
      const pagadoB = b.pagadoCentavos + m, saldoB = b.saldoCentavos - m
      const destino = await tx.pedido.findUniqueOrThrow({ where: { id: b.pedidoId }, select: { estadoEntrega: true } })
      await tx.pedido.update({ where: { id: b.pedidoId }, data: { totalPagado: dinero(pagadoB), saldo: dinero(saldoB),
        estadoPago: calcularEstadoPago(b.totalCentavos / 100, pagadoB / 100, destino.estadoEntrega) } })
      await tx.factura.update({ where: { id: b.facturaId }, data: { montoPagado: dinero(pagadoB), saldo: dinero(saldoB), estado: saldoB === 0 ? 'PAGADA' : 'PARCIAL' } })
      const offlineId = `conciliacion865:${input.requestKey}`
      const puntosA = { clienteId: titular, pedidoId: a.pedidoId, facturaId: a.facturaId, monto: m/100, saldoResultante: a.saldoCentavos/100,
        totalPagadoResultante: a.pagadoCentavos/100, offlineId }
      await registrarReceivableEntry(tx, { ...puntosA, tipo: 'PAGO' })
      await registrarReceivableEntry(tx, { ...puntosA, tipo: 'REAPLICACION_SALIDA' })
      await registrarReceivableEntry(tx, { clienteId: titular, pedidoId: b.pedidoId, facturaId: b.facturaId,
        tipo: 'REAPLICACION_ENTRADA', monto: m/100, saldoResultante: saldoB/100, totalPagadoResultante: pagadoB/100, offlineId })
      await logAudit({ id: `conciliacion-fiado865:${input.requestKey}`, entidad: 'Pedido', registroId: a.pedidoId, accion: 'UPDATE',
        usuarioId: input.actorId, datos: { operacion:'CONCILIACION_FIADO_865', conciliacionId:evento.id, casoId:caso.id,
          autorizadoPorId:input.autorizadoPorId, autorizacionRef:input.autorizacionRef, propuesta:preview.propuesta,
          pagoR1Id:reconocido.id, pagoR2Id:r2.pagoId, version:preview.version, ingresoNuevoCentavos:0 } }, tx)
      return { conciliacionId: evento.id, casoId: caso.id, montoCentavos: m, pendienteRevisionR1Centavos: preview.propuesta.pendienteRevisionR1Centavos, pendienteRevisionR2Centavos: preview.propuesta.pendienteRevisionR2Centavos, deduped: false, ingresoNuevoCentavos: 0 as const }
    }, { isolationLevel:'ReadCommitted', maxWait:3000, timeout:15000 })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new Error('CONCILIACION_865_CONFLICTO')
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034') throw new Error('CONCILIACION_865_VERSION_OBSOLETA')
    throw err
  }
}
