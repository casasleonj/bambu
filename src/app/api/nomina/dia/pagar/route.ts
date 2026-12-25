import { publishRealtimeEvent } from '@/lib/realtime'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { executeSerializableWithRetry } from '@/lib/serializable'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { formatZodError } from '@/lib/utils'
import { parseDateParam, startOfDayBogota, todayStringBogota } from '@/lib/dates'
import { dayInBogota } from '@/lib/date-helpers'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { nominaQueCubre } from '@/lib/nomina-cobertura'
import { comisionDiaConEstado, comisionSelladoresDia } from '@/lib/comision-pagada'
import { dondeParticipa, partesDe, SELECT_PRODUCCION_REPARTO } from '@/lib/equipo-produccion'
import { bloquearDeudasTrabajador, calcularDescuentoDelPago, aplicarDeducciones } from '@/lib/descuento-deuda-db'
import { centavosComision, construirEvidenciaComision, evidenciaReparto, evidenciaProduccion } from '@/lib/comision-evidencia'
import { calcularEntregaRedondeo, entregadoPagoCentavos, saldoRedondeoTrabajadorCentavos } from '@/lib/redondeo-pago'
import { ObservacionOpcionalSchema } from '@/lib/observacion-pago'

/**
 * POST /api/nomina/dia/pagar — el ADMIN/CONTADOR marca que le pagó al repartidor la comisión
 * pendiente de un día (#499). El monto NUNCA lo manda el cliente: sale de la comisión calculada
 * menos lo ya pagado. `montoEsperado` (opcional) detecta una pantalla desactualizada: si no
 * coincide, responde 409 con las cifras vigentes y no paga nada. `offlineId` hace idempotente
 * el reintento y el doble toque.
 *
 * #1029 HU-06: el efectivo se entrega redondeado a la centena y la diferencia pasa al siguiente pago del trabajador
 * (`ajusteRedondeo`). La pantalla manda `saldoEsperado` y `entregadoEsperado`; si el servidor calcula otra cosa, 409 sin pagar.
 * Sin esos campos (cliente anterior) el pago es exacto y no toca el saldo, como antes.
 */

const PagarComisionSchema = z.object({
  trabajadorId: z.string().min(1),
  fecha: z.string().refine(v => parseDateParam(v, '') === v && v !== '', 'Fecha inválida (YYYY-MM-DD)'),
  // Opcional únicamente para reconocer reintentos ya aceptados de clientes anteriores.
  fechaPagoReal: z.string().refine(v => parseDateParam(v, '') === v && v !== '', 'Día del pago inválido (YYYY-MM-DD)').optional(),
  offlineId: z.string().min(8).max(100),
  montoEsperado: z.coerce.number().min(0).optional(),
  // #569: descuento de deudas que la pantalla mostró. Si el cálculo vigente es otro, no se paga nada (409).
  descuentoEsperado: z.coerce.number().min(0).optional(),
  // #305: con qué se pagó. Sin indicarlo se asume EFECTIVO (clientes anteriores). Solo EFECTIVO sale de la caja del cierre.
  metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA']).default('EFECTIVO'),
  // #645: REPARTO = comisión del repartidor por entregas; PRODUCCION = comisión del sellador por lo producido. Sin indicarlo se
  // busca primero como repartidor y luego como sellador (clientes anteriores).
  concepto: z.enum(['REPARTO', 'PRODUCCION']).optional(),
  // #1029 HU-06: saldo de redondeo que mostró la pantalla (positivo: a favor del trabajador) y lo que dijo que se entrega.
  saldoEsperado: z.coerce.number().min(-1_000).max(1_000).optional(),
  entregadoEsperado: z.coerce.number().min(0).optional(),
  // #1264: observación interna opcional del pago. Texto plano <=500; `trim`, vacío/espacios = sin nota.
  // Opcional: un cliente anterior que no la manda obtiene `null` y un reintento viejo no choca.
  observacion: ObservacionOpcionalSchema,
}).refine(d => (d.saldoEsperado === undefined) === (d.entregadoEsperado === undefined), {
  message: 'saldoEsperado y entregadoEsperado van juntos', path: ['entregadoEsperado'],
})

class PagoComisionError extends Error {
  constructor(
    readonly status: number,
    mensaje: string,
    readonly codigo: string,
    readonly datos?: Record<string, number | string>,
  ) {
    super(mensaje)
    this.name = 'PagoComisionError'
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(['ADMIN', 'CONTADOR'], authResult)
  if (roleCheck instanceof Response) return roleCheck

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return apiError('Cuerpo inválido', 400)
  }
  const parsed = PagarComisionSchema.safeParse(body)
  if (!parsed.success) return apiError(formatZodError(parsed.error), 400)
  const { trabajadorId, fecha, fechaPagoReal, offlineId, montoEsperado, descuentoEsperado, metodo, concepto: conceptoPedido, saldoEsperado, entregadoEsperado, observacion } = parsed.data

  const dia = startOfDayBogota(fecha)
  if (Number.isNaN(dia.getTime())) return apiError('Fecha inválida', 400)
  if (fecha > todayStringBogota()) return apiError('No se puede pagar la comisión de un día que no ha llegado', 422, { code: 'FECHA_FUTURA' })
  if (fechaPagoReal && fechaPagoReal > todayStringBogota()) return apiError('El día en que se entregó el dinero no puede ser futuro', 422, { code: 'FECHA_PAGO_FUTURA' })
  // El dinero no puede entregarse antes del trabajo que paga; sin esta cota se podía atribuir efectivo a un día arbitrario del pasado.
  if (fechaPagoReal && fechaPagoReal < fecha) return apiError('El día en que se entregó el dinero no puede ser anterior al día trabajado', 422, { code: 'FECHA_PAGO_ANTERIOR_AL_TRABAJO' })

  const userId = (authResult.user as { id?: string } | undefined)?.id

  try {
    const resultado = await executeSerializableWithRetry(async (tx) => {
      let concepto: 'REPARTO' | 'PRODUCCION' = 'REPARTO'
      const previo = await tx.pagoComisionRepartidor.findUnique({ where: { offlineId } })
      if (previo) {
        if (previo.trabajadorId !== trabajadorId || previo.fecha.getTime() !== dia.getTime()
          || previo.metodo !== metodo
          || (conceptoPedido !== undefined && previo.concepto !== conceptoPedido)
          || (fechaPagoReal !== undefined && (!previo.fechaPagoReal || dayInBogota(previo.fechaPagoReal) !== fechaPagoReal))
          || (montoEsperado !== undefined && Math.round(Number(previo.monto) * 100) !== Math.round(montoEsperado * 100))
          || (entregadoEsperado !== undefined && entregadoPagoCentavos(previo) !== Math.round(entregadoEsperado * 100))
          // #1264: la nota viaja con el intento; si la petición no la manda (cliente anterior), no se compara.
          // Un reintento con otro texto para la misma clave es un conflicto: la nota ya escrita no se reescribe.
          || (observacion !== undefined && (previo.observacion ?? null) !== observacion)) {
          throw new PagoComisionError(409, 'Esa clave de reintento ya se usó para otro pago', 'OFFLINE_ID_EN_USO')
        }
        return { pago: previo, deduped: true as const, saldoRedondeoCentavos: await saldoRedondeoTrabajadorCentavos(tx, trabajadorId) }
      }

      if (!fechaPagoReal) throw new PagoComisionError(422, 'Indica el día en que se entregó el dinero. Si el formulario es anterior, actualiza la aplicación.', 'FECHA_PAGO_REQUERIDA')
      const diaPago = startOfDayBogota(fechaPagoReal)
      // Misma exclusión que el cierre, y comprobación dentro de Serializable: no cruzar un cierre concurrente.
      await acquireAdvisoryLockTx(tx, 'CIERRE', diaPago.toISOString())
      const cerrado = await tx.cierreDia.findUnique({ where: { fecha: diaPago }, select: { id: true } })
      if (cerrado) throw new PagoComisionError(409, 'Ese día ya está cerrado. El pago requiere conciliación; no se modifica el cierre guardado.', 'DIA_CERRADO')

      const cubre = await nominaQueCubre(tx, trabajadorId, dia)
      if (cubre) {
        throw new PagoComisionError(409, 'Ese día ya está dentro de una nómina de este trabajador: la comisión se paga por la nómina', 'NOMINA_EXISTENTE')
      }

      const filas = conceptoPedido === 'PRODUCCION' ? [] : await comisionDiaConEstado(tx, fecha)
      const repartidor = filas.find((f) => f.trabajadorId === trabajadorId)
      // #645: el sellador cobra su comisión de la Producción del día; se paga con el mismo botón y la misma regla.
      const sellador = repartidor || conceptoPedido === 'REPARTO' ? undefined : (await comisionSelladoresDia(tx, fecha, dia, new Date(dia.getTime() + 86_400_000)))
        .find((f) => f.trabajadorId === trabajadorId)
      concepto = sellador ? 'PRODUCCION' : 'REPARTO'
      const fila = repartidor ?? (sellador ? { total: sellador.total, pagado: sellador.pagado, pendiente: sellador.pendiente, revisiones: [] as unknown[] } : undefined)
      if (!fila) throw new PagoComisionError(404, 'Ese trabajador no cobra comisión ese día', 'TRABAJADOR_SIN_COMISION')
      if (fila.revisiones.length > 0) throw new PagoComisionError(409, 'Hay entregas por conciliar de este repartidor. Revisa su detalle antes de pagar.', 'COMISION_POR_CONCILIAR')
      if (fila.pendiente <= 0) throw new PagoComisionError(409, 'No hay comisión pendiente de pagar ese día', 'NADA_PENDIENTE', { total: fila.total, pagado: fila.pagado })
      if (montoEsperado !== undefined && Math.abs(montoEsperado - fila.pendiente) > 0.001) {
        throw new PagoComisionError(409, 'La comisión cambió mientras mirabas la pantalla. Revisa el valor nuevo', 'MONTO_CAMBIO', { pendiente: fila.pendiente, total: fila.total, pagado: fila.pagado })
      }

      // Conservar la misma lectura Serializable y la fórmula aprobada; no recalcular tarifas.
      // Para sellado, guardar los items persistidos que originaron la suma de la fila.
      const detalleEvidencia = repartidor
        ? evidenciaReparto(repartidor)
        // #630 F4B-2: la evidencia guarda SU parte de cada registro (sellador: lo que queda; ayudante: lo suyo), con los
        // mismos ítems guardados como desglose, para que el total del pago cuadre con lo que se le paga a él.
        : evidenciaProduccion(partesDe(await tx.produccion.findMany({
          where: { AND: [dondeParticipa(trabajadorId), { fecha: { gte: dia, lt: new Date(dia.getTime() + 86_400_000) } }] },
          orderBy: [{ turno: 'asc' }, { id: 'asc' }],
          select: SELECT_PRODUCCION_REPARTO,
        }), trabajadorId).map((parte) => ({
          id: parte.produccionId, turno: parte.turno, comSellTotal: parte.totalCentavos / 100,
          items: parte.items.map((i) => ({ id: i.id, producto: i.producto, producido: i.unidades, comSellador: i.importeCentavos / 100 })),
        })))

      // #569: descuento automático de deudas con plan en días, calculado en el servidor sobre el bruto de ESTE pago.
      await bloquearDeudasTrabajador(tx, trabajadorId)
      const descuento = await calcularDescuentoDelPago(tx, trabajadorId, centavosComision(fila.pendiente), todayStringBogota())
      if (descuentoEsperado !== undefined && Math.round(descuentoEsperado * 100) !== descuento.descuentoCentavos) {
        throw new PagoComisionError(409, 'El descuento de deudas cambió mientras mirabas la pantalla. Revisa los valores nuevos', 'DESCUENTO_CAMBIO', { descuento: descuento.descuentoCentavos / 100, pendiente: fila.pendiente })
      }
      // #1029 HU-06: saldo de redondeo leído bajo el mismo candado por trabajador que las deudas (ordena los pagos que lo mueven).
      const saldoAnteriorCentavos = await saldoRedondeoTrabajadorCentavos(tx, trabajadorId)
      const entrega = entregadoEsperado === undefined ? null : calcularEntregaRedondeo({
        netoCentavos: centavosComision(fila.pendiente) - descuento.descuentoCentavos, saldoAnteriorCentavos, metodo,
      })
      if (entrega && (Math.round((saldoEsperado ?? 0) * 100) !== saldoAnteriorCentavos || Math.round((entregadoEsperado ?? 0) * 100) !== entrega.entregadoCentavos)) {
        throw new PagoComisionError(409, 'El saldo del redondeo cambió mientras mirabas la pantalla. Revisa lo que se entrega', 'SALDO_REDONDEO_CAMBIO', {
          saldo: saldoAnteriorCentavos / 100, entregado: entrega.entregadoCentavos / 100, pendiente: fila.pendiente,
        })
      }
      const ajusteCentavos = entrega?.ajusteCentavos ?? 0
      const pago = await tx.pagoComisionRepartidor.create({
        data: { trabajadorId, fecha: dia, fechaPagoReal: diaPago, monto: fila.pendiente, descuentoDeuda: descuento.descuentoCentavos / 100, ajusteRedondeo: ajusteCentavos / 100, metodo, concepto, pagadoPorId: userId ?? null, offlineId, observacion: observacion ?? null },
      })
      if (descuento.deducciones.length > 0) await aplicarDeducciones(tx, { pagoComisionId: pago.id }, descuento.deducciones)
      // Una única evidencia por pago. Si no se puede guardar, la transacción completa revierte.
      // Los reintentos retornan arriba y jamás reconstruyen la evidencia original.
      const evidencia = construirEvidenciaComision({
        trabajadorId, fechaTrabajo: fecha, fechaPagoRealDeclarada: fechaPagoReal,
        registradoAt: pago.createdAt.toISOString(), totalCentavos: centavosComision(fila.total),
        pagadoAntesCentavos: centavosComision(fila.pagado), desembolsoCentavos: centavosComision(pago.monto),
      }, detalleEvidencia)
      await tx.pagoComisionEvidencia.create({ data: { pagoId: pago.id, datos: evidencia } })
      await logAudit({
        entidad: 'PagoComisionRepartidor', registroId: pago.id, accion: 'CREATE',
        datos: { trabajadorId, fecha, fechaPagoReal, monto: Number(pago.monto), descuentoDeuda: Number(pago.descuentoDeuda),
          ajusteRedondeo: ajusteCentavos / 100, entregado: entregadoPagoCentavos(pago) / 100, saldoRedondeoAnterior: saldoAnteriorCentavos / 100,
          saldoRedondeoQueda: (saldoAnteriorCentavos - ajusteCentavos) / 100, metodo: pago.metodo, concepto, registradoAt: pago.createdAt.toISOString(), evidenciaVersion: evidencia.version, evidenciaDesgloseCuadra: evidencia.desgloseCuadra,
          // #1264: solo se registra si hay nota; el texto no va a la auditoría.
          observacionPresente: pago.observacion !== null },
        usuarioId: userId,
      }, tx)
      return { pago, deduped: false as const, saldoRedondeoCentavos: saldoAnteriorCentavos - ajusteCentavos }
    }, 'nomina/dia/pagar')

    if (!resultado.deduped && resultado.pago.metodo === 'EFECTIVO') void publishRealtimeEvent('caja.updated', 'efectivo').catch(() => {})
    return apiSuccess({
      pago: { id: resultado.pago.id, monto: Number(resultado.pago.monto), descuentoDeuda: Number(resultado.pago.descuentoDeuda), neto: Math.round((Number(resultado.pago.monto) - Number(resultado.pago.descuentoDeuda)) * 100) / 100,
        ajusteRedondeo: Number(resultado.pago.ajusteRedondeo), entregado: entregadoPagoCentavos(resultado.pago) / 100, metodo: resultado.pago.metodo, fecha,
        fechaPagoReal: resultado.pago.fechaPagoReal ? dayInBogota(resultado.pago.fechaPagoReal) : null,
        observacion: resultado.pago.observacion ?? null,
        createdAt: resultado.pago.createdAt },
      // Saldo de redondeo que le queda al trabajador ahora (positivo: a favor de él).
      saldoRedondeo: resultado.saldoRedondeoCentavos / 100,
      deduped: resultado.deduped,
    }, resultado.deduped ? 200 : 201)
  } catch (error) {
    if (error instanceof PagoComisionError) {
      return apiError(error.message, error.status, { code: error.codigo, ...(error.datos ? { impacto: error.datos } : {}) })
    }
    if (error instanceof Error && error.message === 'DEUDA_SALDO_CAMBIO') {
      return apiError('El saldo de una deuda cambió mientras se pagaba. No se pagó nada; revisa y reintenta.', 409, { code: 'DESCUENTO_CAMBIO' })
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return apiError('Esa clave de reintento ya se usó para otro pago', 409, { code: 'OFFLINE_ID_EN_USO' })
    }
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error pagando comisión del repartidor:')
    return apiError('No se pudo registrar el pago de la comisión', 500)
  }
}
