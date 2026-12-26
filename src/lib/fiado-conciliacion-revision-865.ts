import type { Prisma, PrismaClient } from '@prisma/client'
import { huellaConciliacion865, prepararPropuestaConciliacion865, type SolicitudPreviewConciliacion865 } from './fiado-conciliacion-preview-865'
import { claveReciboHistorico865, prepararSoportes865, referenciaSoportes865, type EvidenciaConciliacion865 } from './fiado-conciliacion-soportes-865'
import { confirmarConciliacion865 } from './fiado-conciliacion-command-865'

/** Adaptador de la revisión administrativa. La sesión se comprueba en cada
 * llamada. La ausencia de un registro nunca acredita por sí sola R1; el
 * administrador aporta los tres documentos y deja constancia de su revisión.
 * El sistema acredita el nexo y caja de R2 con sus propias fuentes. */
export async function construirRevision865(tx: Prisma.TransactionClient, actorId: string, entrada: EvidenciaConciliacion865) {
  if (!await tx.user.findFirst({ where: { id: actorId, activo: true, rol: 'ADMIN' }, select: { id: true } })) {
    throw new Error('CONCILIACION_865_SIN_AUTORIZACION')
  }
  const soportes = prepararSoportes865(entrada)
  const refs = referenciaSoportes865(soportes)
  const destino = await tx.factura.findUnique({
    where: { id: entrada.facturaDestinoId },
    select: { clienteId: true, negocioId: true, numero: true, pedido: { select: { clienteId: true, negocioId: true } } },
  })
  if (!destino || destino.clienteId !== destino.pedido.clienteId || destino.negocioId !== destino.pedido.negocioId) {
    throw new Error('CONCILIACION_865_IDENTIDAD')
  }
  const pago = await tx.pago.findFirst({
    where: { id: entrada.pagoR2Id, pedido: { clienteId: destino.clienteId, negocioId: destino.negocioId } },
    select: { recibidoPor: { select: { nombre: true, activo: true } }, pedido: { select: { factura: { select: { id: true, numero: true, clienteId: true, negocioId: true } } } } },
  })
  const origen = pago?.pedido.factura
  if (!origen || origen.clienteId !== destino.clienteId || origen.negocioId !== destino.negocioId) {
    throw new Error('CONCILIACION_865_IDENTIDAD')
  }
  const receptor = await tx.trabajador.findFirst({ where: { id: entrada.receptorR1Id, rol: 'REPARTIDOR' },
    select: { id: true, nombre: true, activo: true } })
  if (!receptor) throw new Error('CONCILIACION_865_IDENTIDAD')
  const solicitud: SolicitudPreviewConciliacion865 = {
    clienteId: destino.clienteId, pagoR2Id: entrada.pagoR2Id, facturaDestinoId: entrada.facturaDestinoId,
    fechaR1: entrada.fechaR1,
    reciboR1: {
      reciboId: claveReciboHistorico865(receptor.id, entrada.reciboR1.referencia),
      evidenciaRef: refs.r1, facturaId: origen.id, receptorId: receptor.id,
      metodo: entrada.metodoR1, montoCentavos: entrada.montoR1Centavos,
      estado: 'ACREDITADO_NO_REGISTRADO_NO_ENTREGADO',
    }, intencionR2: { estado: 'ACREDITADA', facturaId: entrada.facturaDestinoId, evidenciaRef: refs.r2 },
  }
  const preview = await prepararPropuestaConciliacion865(tx, solicitud)
  return { solicitud, preview, soportes, receptor, receptorR2: pago?.recibidoPor ?? null, facturaOrigenNumero: origen.numero, facturaDestinoNumero: destino.numero }
}

export async function leerRevision865(db: Pick<PrismaClient,'$transaction'>, actorId: string, entrada: EvidenciaConciliacion865) {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    return construirRevision865(tx, actorId, entrada)
  }, { isolationLevel: 'RepeatableRead' })
}

/** Vincula el acto exacto al administrador y a los bytes/referencias que
 * efectivamente revisó. No convierte una atestación humana en prueba
 * automatizada; la versión del saldo se revalida dentro del comando. */
export function versionRevision865(
  actorId: string,
  versionPropuesta: string,
  soportes: ReturnType<typeof prepararSoportes865>,
) {
  return huellaConciliacion865({ actorId, versionPropuesta,
    soportes: soportes.map(({ tipo, sha256, mime, referencia }) => ({ tipo, sha256, mime, referencia })) })
}

export async function confirmarRevision865(db: Pick<PrismaClient,'$transaction'>, actorId: string,
  entrada: EvidenciaConciliacion865, versionPropuesta: string, versionRevision: string, requestKey: string) {
  // Reconstruir la identidad en servidor. Incluso un reintento ya confirmado
  // puede recuperar el acto: el comando deduplica antes de evaluar el saldo.
  const revision = await leerRevision865(db, actorId, entrada)
  if (versionRevision !== versionRevision865(actorId, versionPropuesta, revision.soportes)) {
    throw new Error('CONCILIACION_865_VERSION_OBSOLETA')
  }
  return confirmarConciliacion865(db, {
    solicitud: revision.solicitud, version: versionPropuesta, requestKey, actorId,
    autorizadoPorId: actorId, autorizacionRef: `revision865:${requestKey}`, soportes: revision.soportes,
  })
}
