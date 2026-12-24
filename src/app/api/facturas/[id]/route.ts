import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { apiSuccess, apiError } from '@/lib/api-response'
import { logger } from '@/lib/logger'
import { negocioIdentidadSelect, resolverIdentidadComercialFactura } from '@/lib/factura-identidad-comercial'
import { correccionPagoActiva } from '@/lib/correccion-pago-flag'
import { leerReaplicacionesFactura865 } from '@/lib/factura-reaplicaciones-865-db'
import { proyectarVistaConciliada865 } from '@/lib/factura-reaplicaciones-vista-865'
import { leerHistorialFactura } from '@/lib/factura-historial-pagos-db'
import { ocultarDetalleCorrecciones, type HistorialPagos } from '@/lib/factura-historial-pagos'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  // #556: la lectura también es del ASISTENTE.
  const roleCheck = await requireRole(['ADMIN', 'CONTADOR', 'ASISTENTE'], authResult)
  if (roleCheck instanceof Response) return roleCheck

  try {
    const { id } = await params

    return await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const factura = await tx.factura.findUnique({
      where: { id },
      include: {
        cliente: true,
        pedido: {
          include: {
            items: true,
            negocio: { select: negocioIdentidadSelect },
          },
        },
        abonos: {
          orderBy: { fecha: 'desc' },
        },
        notasCredito: true,
        createdBy: {
          select: { username: true },
        },
      },
    })

    if (!factura) {
      return apiError('Factura no encontrada', 404)
    }

    // #796 (paso 1): historial de pagos armado desde los PAGOS (cada uno una vez, también el que no tiene abono).
    // Si falla, la factura se entrega igual y la pantalla muestra su estado de error; `abonos` se conserva.
    let historialPagos: HistorialPagos | null = null
    let historialPagosError = false
    // Quién puede imprimir el historial INTERNO lo decide el servidor (mismos roles que ven el detalle de las correcciones).
    let puedeVerHistorialInterno = false
    let conciliacionVista: ReturnType<typeof proyectarVistaConciliada865> = { estado: 'REVISAR' }
    try {
      const completo = await leerHistorialFactura(tx, factura.id, factura.pedidoId)
      // Condición del PO: no ampliar privilegios. Hoy el ASISTENTE lee la factura pero no el detalle de las correcciones.
      const rol = (authResult.user as { role?: string } | undefined)?.role
      puedeVerHistorialInterno = rol === 'ADMIN' || rol === 'CONTADOR'
      // «Corregir»: solo ADMIN y CONTADOR (misma regla que corregir un abono, #309). Corregir un pago SIN abono además exige
      // la bandera encendida (ADR-002); mientras esté apagada esas filas no ofrecen la acción.
      const conAcciones: HistorialPagos = {
        ...completo,
        pagos: completo.pagos.map((p) => ({
          ...p,
          corregir: puedeVerHistorialInterno && p.corregir && (p.corregir.via === 'ABONO' || correccionPagoActiva()) ? p.corregir : null,
        })),
      }
      const lectura = await leerReaplicacionesFactura865(tx, factura.id, conAcciones, Math.round(Number(factura.montoPagado) * 100))
      if (lectura.estado !== 'NO_APLICA') {
        const actorId = authResult.user.id
        if (!actorId) return apiError('No autorizado', 401)
        const usuario = await tx.user.findFirst({ where: { id: actorId, activo: true }, select: { rol: true } })
        if (!usuario || usuario.rol !== rol) return apiError('No tiene permisos para esta acción', 403)
      }
      conciliacionVista = proyectarVistaConciliada865(lectura, conAcciones, rol === 'ADMIN' || rol === 'CONTADOR' ? rol : 'ASISTENTE')
      // El recibo físico no representa necesariamente la asignación efectiva.
      // No devolver historial ni abonos originales a ninguna audiencia por
      // la vía antigua si hay una conciliación o su lectura es incierta.
      if (conciliacionVista.estado === 'NO_APLICA') historialPagos = puedeVerHistorialInterno ? conAcciones : ocultarDetalleCorrecciones(conAcciones)
      if (conciliacionVista.estado === 'REVISAR') historialPagosError = true
    } catch (err) {
      historialPagosError = true
      logger.error({ err: err instanceof Error ? err.message : 'Unknown', facturaId: id }, 'factura: no se pudo armar el historial de pagos')
    }

    const identidadComercial = resolverIdentidadComercialFactura(factura)
    const { negocio: _negocio, ...pedidoSinNegocio } = factura.pedido
    const respuesta = apiSuccess({
      factura: { ...factura, abonos: conciliacionVista.estado === 'NO_APLICA' ? factura.abonos : [], pedido: pedidoSinNegocio, identidadComercial, conciliacionVista },
      historialPagos, historialPagosError, puedeVerHistorialInterno,
    })
    respuesta.headers.set('Cache-Control', 'private, no-store')
    return respuesta
    }, { isolationLevel: 'RepeatableRead', maxWait: 3000, timeout: 20000 })
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching factura:')
    return apiError('No se pudo verificar la factura. Vuelve a consultarla.', 500)
  }
}
