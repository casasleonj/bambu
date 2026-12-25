import { publishRealtimeEvent } from '@/lib/realtime'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logAudit } from '@/lib/audit'
import { logger } from '@/lib/logger'
import { z } from 'zod'
import { formatZodError } from '@/lib/utils'
import { FechaPagoError, fechaDePagoNomina } from '@/lib/fecha-pago-efectiva'
import { bloquearDeudasTrabajador } from '@/lib/descuento-deuda-db'
import { calcularEntregaRedondeo, entregadoNominaCentavos, saldoRedondeoTrabajadorCentavos } from '@/lib/redondeo-pago'
import { ObservacionOpcionalSchema } from '@/lib/observacion-pago'

// #641: con qué se paga la nómina. Solo EFECTIVO dentro de la caja genera el egreso que resta del cierre.
const PagarNominaSchema = z.object({
  metodo: z.enum(['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA']).default('EFECTIVO'),
  fueraDeCaja: z.boolean().default(false),
  // #673: día en que realmente se pagó (YYYY-MM-DD, Bogotá), opcional: los sueldos a veces se atrasan o se adelantan. Sin
  // indicarlo, o con hoy, es el pago normal. No cambia el periodo que cubre la nómina; solo cuándo salió el dinero.
  fechaPago: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha del pago debe ser AAAA-MM-DD').optional(),
  motivoFecha: z.string().max(500).optional(),
  // #1264: observación interna opcional del pago de la nómina. Texto plano <=500; `trim`, vacío/espacios = sin nota.
  // Opcional: un cliente anterior que no la manda obtiene `null` sin romper el pago.
  observacion: ObservacionOpcionalSchema,
  // #1029 HU-06 parte 2: saldo de redondeo que mostró la pantalla (positivo: a favor del trabajador) y lo que dijo que se
  // entrega. Si el servidor calcula otra cosa, 409 sin pagar. Sin estos campos (cliente anterior) se paga exacto, como antes.
  saldoEsperado: z.coerce.number().min(-1_000).max(1_000).optional(),
  entregadoEsperado: z.coerce.number().min(0).optional(),
}).refine(d => (d.saldoEsperado === undefined) === (d.entregadoEsperado === undefined), {
  message: 'saldoEsperado y entregadoEsperado van juntos', path: ['entregadoEsperado'],
})

/** #1029 HU-06: lo entregado no coincide con lo que mostró la pantalla. La transacción se revierte: no se paga nada. */
class RedondeoCambioError extends Error {
  constructor(readonly impacto: { total: number; saldo: number; entregado: number }) {
    super('Lo que se entrega cambió mientras mirabas la pantalla (saldo de redondeo o total de la nómina). No se pagó nada; revisa las cifras nuevas.')
    this.name = 'RedondeoCambioError'
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(['ADMIN'], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const { id } = await params
    const body = await request.json()
    const userId = (authResult.user as { id?: string } | undefined)?.id

    if (body.action === 'PAGAR') {
      const parsedPago = PagarNominaSchema.safeParse(body)
      if (!parsedPago.success) return apiError(formatZodError(parsedPago.error), 400)
      const { metodo, fueraDeCaja, saldoEsperado, entregadoEsperado, observacion } = parsedPago.data
      const afectaCaja = metodo === 'EFECTIVO' && !fueraDeCaja
      const { fechaDelPago, nota } = fechaDePagoNomina(parsedPago.data) // #673: lanza FechaPagoError
      const result = await prisma.$transaction(async (tx) => {
        // FIX F-N9 (hallazgo 15): atomic check-and-set.
        // Antes: findUnique + check + update (3 queries). Dos requests
        // simultáneos podían ambos leer estado=PENDIENTE, ambos pasar
        // el check, ambos ejecutar el update, y ambos crear un Gasto
        // con el mismo monto → doble egreso de caja (crítico: cobra
        // doble a la empresa).
        //
        // Ahora: updateMany con condición sobre estado. PostgreSQL
        // aplica row-lock implícito. Si dos requests llegan casi
        // simultáneos, uno commitea primero (count=1), el segundo
        // ve count=0 porque la fila ya no tiene estado PENDIENTE.
        const updateResult = await tx.nomina.updateMany({
          where: { id, estado: 'PENDIENTE' },
          // #1264: la observación se escribe en el mismo check-and-set atómico que pasa la nómina a PAGADA:
          // un segundo intento (PAGADA) no la sobrescribe y la nota queda write-once.
          data: { estado: 'PAGADA', fechaPago: fechaDelPago, metodoPago: metodo, pagoFueraDeCaja: fueraDeCaja, observacion: observacion ?? null },
        })

        if (updateResult.count === 0) {
          // Determinar la causa específica del 409
          const current = await tx.nomina.findUnique({ where: { id } })
          if (!current) throw new Error('Nómina no encontrada')
          if (current.estado === 'PAGADA') throw new Error('La nómina ya está pagada')
          if (current.estado === 'ANULADA') throw new Error('No se puede pagar una nómina anulada')
          throw new Error('Estado de nómina inválido')
        }

        // Re-leer la nómina con el trabajdor para crear el Gasto
        const updated = await tx.nomina.findUnique({
          where: { id },
          include: { trabajador: true },
        })
        if (!updated) throw new Error('Nómina no encontrada')  // no debería pasar

        // #1029 HU-06 parte 2: el efectivo (también el de «por fuera de la caja», decisión del PO) se entrega redondeado a la
        // centena con el saldo del trabajador aplicado; otros medios pagan exacto con el saldo aplicado. La nómina queda exacta.
        // El saldo se lee bajo el mismo candado por trabajador que ordena los pagos de comisión (y las deudas).
        let ajusteCentavos = 0
        let saldoAnteriorCentavos: number | null = null
        if (entregadoEsperado !== undefined) {
          await bloquearDeudasTrabajador(tx, updated.trabajadorId)
          saldoAnteriorCentavos = await saldoRedondeoTrabajadorCentavos(tx, updated.trabajadorId)
          const totalCentavos = Math.round(Number(updated.total) * 100)
          // Una nómina con total negativo (descuentos mayores que lo devengado) no entrega dinero: se paga como antes, sin redondeo.
          const entrega = totalCentavos < 0 ? null : calcularEntregaRedondeo({ netoCentavos: totalCentavos, saldoAnteriorCentavos, metodo })
          const entregadoCentavos = entrega ? entrega.entregadoCentavos : totalCentavos
          if (Math.round((saldoEsperado ?? 0) * 100) !== saldoAnteriorCentavos || Math.round(entregadoEsperado * 100) !== entregadoCentavos) {
            throw new RedondeoCambioError({ total: totalCentavos / 100, saldo: saldoAnteriorCentavos / 100, entregado: entregadoCentavos / 100 })
          }
          ajusteCentavos = entrega?.ajusteCentavos ?? 0
        }
        const pagada = await tx.nomina.update({
          where: { id },
          data: { ajusteRedondeo: ajusteCentavos / 100, pagoRegistradoAt: new Date() },
          include: { trabajador: true },
        })

        // #641: el egreso de caja solo existe si se pagó en efectivo y dentro de la caja; así el dinero
        // se cuenta una sola vez y un pago por Nequi o por fuera de la caja no baja el efectivo del cierre.
        if (afectaCaja) {
          const periodo = `${new Date(updated.fechaInicio).toLocaleDateString()} - ${new Date(updated.fechaFin).toLocaleDateString()}`
          await tx.gasto.create({
            data: {
              categoria: 'NOMINA',
              descripcion: `Pago nómina - ${updated.trabajador.nombre} (${periodo})`,
              // #1029 HU-06: la caja resta lo ENTREGADO (total + ajuste de redondeo), no la nómina exacta.
              monto: entregadoNominaCentavos(pagada) / 100,
              responsable: updated.trabajador.nombre,
              trabajadorId: updated.trabajadorId,
              fecha: fechaDelPago,
              ...(nota ? { notas: nota } : {}),
              // #1264: referencia explícita y nullable al pago de nómina que origina este egreso de caja.
              // Solo se asigna aquí, al crear el gasto en efectivo dentro de caja; nunca se rellena en históricos.
              nominaId: id,
            },
          })
        }

        return { nomina: pagada, saldoAnteriorCentavos }
      })

      const entregado = entregadoNominaCentavos(result.nomina) / 100
      const saldoRedondeo = result.saldoAnteriorCentavos === null ? null
        : (result.saldoAnteriorCentavos - Math.round(Number(result.nomina.ajusteRedondeo) * 100)) / 100
      logAudit({
        entidad: 'Nomina',
        registroId: id,
        accion: 'UPDATE',
        datos: { total: result.nomina.total, trabajador: result.nomina.trabajador.nombre, action: 'PAGAR', metodo, fueraDeCaja,
          ajusteRedondeo: Number(result.nomina.ajusteRedondeo), entregado,
          observacionPresente: result.nomina.observacion !== null,
          ...(result.saldoAnteriorCentavos === null ? {} : { saldoRedondeoAnterior: result.saldoAnteriorCentavos / 100, saldoRedondeoQueda: saldoRedondeo }) },
        usuarioId: userId,
      }).catch(() => {})

      // `saldoRedondeo`: saldo que le queda al trabajador (positivo: a favor). `null` si el cliente no pidió redondeo.
      void publishRealtimeEvent('caja.updated', 'efectivo').catch(() => {})
      return apiSuccess({ nomina: result.nomina, entregado, saldoRedondeo })
    }

    if (body.action === 'ANULAR') {
      const result = await prisma.$transaction(async (tx) => {
        // FIX F-N9 (mismo patrón que PAGAR): atomic check-and-set.
        // updateMany con condición sobre estado previene doble anulación.
        // El update acepta PENDIENTE o PAGADA → ANULADA atómicamente.
        // Necesitamos saber el estado ANTERIOR para saber si crear
        // reversión de gasto, por eso hacemos findUnique + updateMany
        // dentro de la misma tx (la tx garantiza que el estado leído
        // es el mismo que se actualiza).
        const before = await tx.nomina.findUnique({
          where: { id },
          include: { trabajador: true },
        })

        if (!before) throw new Error('Nómina no encontrada')
        if (before.estado === 'ANULADA') throw new Error('La nómina ya está anulada')

        const updateResult = await tx.nomina.updateMany({
          where: { id, estado: { in: ['PENDIENTE', 'PAGADA'] } },
          data: { estado: 'ANULADA' },
        })

        if (updateResult.count === 0) {
          throw new Error('La nómina ya está anulada')
        }

        // Si estaba PAGADA, revertir el gasto correspondiente. Las pagadas con medio distinto de efectivo
        // o por fuera de la caja (#641) nunca generaron egreso, así que no hay nada que revertir.
        const generoEgreso = before.metodoPago === null || (before.metodoPago === 'EFECTIVO' && !before.pagoFueraDeCaja)
        if (before.estado === 'PAGADA' && generoEgreso) {
          const periodo = `${new Date(before.fechaInicio).toLocaleDateString()} - ${new Date(before.fechaFin).toLocaleDateString()}`
          await tx.gasto.create({
            data: {
              categoria: 'OTRO',
              descripcion: `Reversión nómina anulada - ${before.trabajador.nombre} (${periodo})`,
              // #1029 HU-06: se devuelve lo que salió de la caja (total + ajuste de redondeo). Al quedar ANULADA, su ajuste
              // deja de contar en el saldo del trabajador: el saldo vuelve a como estaba antes de pagarla.
              monto: -entregadoNominaCentavos(before) / 100,
              responsable: before.trabajador.nombre,
              fecha: new Date(),
            },
          })
        }

        // Re-leer la nómina ya con estado ANULADA para devolver
        const updated = await tx.nomina.findUnique({
          where: { id },
          include: { trabajador: true },
        })
        if (!updated) throw new Error('Nómina no encontrada')

        // Revertir descuentos aplicados
        await tx.descuentoRepartidor.updateMany({
          where: { trabajadorId: updated.trabajadorId, aplicadoEnNomina: true },
          data: { aplicadoEnNomina: false },
        })

        // Revertir deducciones de deudas de esta nomina
        const deduccionesDeuda = await tx.deduccionDeuda.findMany({
          where: { nominaId: id },
        })
        for (const dd of deduccionesDeuda) {
          await tx.deudaTrabajador.update({
            where: { id: dd.deudaId },
            data: { montoPendiente: { increment: dd.monto } },
          })
        }
        if (deduccionesDeuda.length > 0) {
          await tx.deduccionDeuda.deleteMany({
            where: { nominaId: id },
          })
        }

        return updated
      })

      logAudit({
        entidad: 'Nomina',
        registroId: id,
        accion: 'UPDATE',
        datos: { total: result.total, trabajador: result.trabajador.nombre, action: 'ANULAR' },
        usuarioId: userId,
      }).catch(() => {})

      void publishRealtimeEvent('caja.updated', 'efectivo').catch(() => {})
      return apiSuccess({ nomina: result })
    }

    return apiError('Acción no válida', 400)
  } catch (error) {
    // #673: fecha de pago futura, inválida o sin motivo: es un error de captura, no del servidor.
    if (error instanceof FechaPagoError) return apiError(error.message, error.status, { code: error.code })
    if (error instanceof RedondeoCambioError) return apiError(error.message, 409, { code: 'SALDO_REDONDEO_CAMBIO', impacto: error.impacto })
    const msg = error instanceof Error ? error.message : 'Unknown'
    logger.error({ err: msg }, 'Error en nomina PUT:')
    if (msg === 'Nómina no encontrada') return apiError(msg, 404)
    if (msg === 'La nómina ya está pagada' || msg === 'La nómina ya está anulada' || msg === 'No se puede pagar una nómina anulada') {
      return apiError(msg, 409)
    }
    return apiError('Error procesando nómina', 500)
  }
}
