import { clienteIdDeLectura } from '@/lib/clientes-unificacion'
import { formatZodError } from '@/lib/utils'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { FacturaCreateSchema } from '@/lib/validators'
import { getNextNumero } from '@/lib/sequence'
import { getPaginationParams, getPrismaPagination, buildPaginationResponse } from '@/lib/pagination'
import {
  parseFacturasFiltros,
  parseFacturasOrden,
  buildFacturasBaseWhere,
  buildFacturasListWhere,
  buildFacturasOrderBy,
  resumirGrupos,
} from '@/lib/facturas-filtros'
import { logAudit } from '@/lib/audit'
import { withAdvisoryLock } from '@/lib/locks'
import type { Factura } from '@prisma/client'
import { logger } from '@/lib/logger'
import { apiSuccess, apiError } from '@/lib/api-response'
import { getFacturaEmpresaSnapshot } from '@/lib/factura-empresa'
import { whereFacturaNegocio } from '@/lib/factura-cuentas-where'
import { negocioIdentidadSelect, negocioIdParaFactura, resolverIdentidadComercialFactura } from '@/lib/factura-identidad-comercial'

export async function GET(request: NextRequest) {
  // FIX CRITICAL (C-SEC-1): Only ADMIN/CONTADOR can read facturas
  // Previously: requireAuth() only — any logged-in user (incl. REPARTIDOR) could read all financial data
  // #556: la lectura también es del ASISTENTE; crear (POST) sigue siendo ADMIN/CONTADOR.
  const authResult = await requireRole(['ADMIN', 'CONTADOR', 'ASISTENTE'])
  if (authResult instanceof Response) return authResult
  const { searchParams } = new URL(request.url)
  const pagination = getPaginationParams(searchParams)

  try {
    const clienteSolicitado = searchParams.get('clienteId')
    if (clienteSolicitado) searchParams.set('clienteId', await clienteIdDeLectura(prisma, clienteSolicitado))
    const filtros = parseFacturasFiltros(searchParams)
    const { sort, dir } = parseFacturasOrden(searchParams)
    const negocioIdFiltro = searchParams.get('negocioId')
    let cuenta = {}
    if (negocioIdFiltro) {
      const negocio = await prisma.negocio.findUnique({ where: { id: negocioIdFiltro }, select: { id: true, clienteId: true } })
      if (!negocio || (filtros.clienteId && filtros.clienteId !== negocio.clienteId)) {
        return apiError('Negocio no encontrado para el cliente', 404)
      }
      cuenta = whereFacturaNegocio(negocio.clienteId, negocio.id)
    }
    const baseWhere = { ...buildFacturasBaseWhere(filtros), ...cuenta }
    const listWhere = { ...buildFacturasListWhere(filtros), ...cuenta }
    const prismaPagination = getPrismaPagination(pagination)

    const [filas, grupos, pendienteMasAntigua] = await Promise.all([
      prisma.factura.findMany({
        where: listWhere,
        orderBy: buildFacturasOrderBy(sort, dir),
        select: {
          id: true,
          clienteId: true,
          negocioId: true,
          numero: true,
          fecha: true,
          subtotal: true,
          total: true,
          saldo: true,
          montoPagado: true,
          estado: true,
          empresaNombre: true,
          empresaNit: true,
          empresaDireccion: true,
          empresaTelefono: true,
          empresaEmail: true,
          cliente: {
            select: {
              id: true,
              nombre: true,
              apellido: true,
              telefono: true,
              direccion: true,
              barrio: true,
            },
          },
          pedido: {
            select: { id: true, numero: true, estadoEntrega: true, clienteId: true, negocioId: true, negocio: { select: negocioIdentidadSelect } },
          },
        },
        ...prismaPagination,
      }),
      // Un solo groupBy por estado alimenta totales, conteos y tamaño de lista.
      prisma.factura.groupBy({
        by: ['estado'],
        where: baseWhere,
        _count: { _all: true },
        _sum: { total: true, saldo: true, montoPagado: true },
      }),
      prisma.factura.aggregate({
        where: { ...baseWhere, saldo: { gt: 0 }, estado: { not: 'ANULADA' } },
        _min: { fecha: true },
      }),
    ])

    // Do not expose the raw joined business of an inconsistent historical order.
    const facturas = filas.map(({ clienteId, negocioId, pedido, ...factura }) => ({
      ...factura,
      pedido: { id: pedido.id, numero: pedido.numero, estadoEntrega: pedido.estadoEntrega },
      identidadComercial: resolverIdentidadComercialFactura({ clienteId, negocioId, pedido }),
    }))
    const resumen = resumirGrupos(
      grupos.map((g) => ({
        estado: g.estado,
        count: g._count._all,
        total: Number(g._sum.total ?? 0),
        montoPagado: Number(g._sum.montoPagado ?? 0),
        saldo: Number(g._sum.saldo ?? 0),
      })),
      filtros,
    )
    const totales = {
      ...resumen.totales,
      pendienteDesde: pendienteMasAntigua._min.fecha,
    }

    return apiSuccess(
      pagination.all
        ? { facturas, total: resumen.totalLista, totales, conteosPorEstado: resumen.conteosPorEstado }
        : {
            ...buildPaginationResponse(facturas, resumen.totalLista, pagination.page!, pagination.pageSize!),
            totales,
            conteosPorEstado: resumen.conteosPorEstado,
          }
    )
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'Unknown' }, 'Error fetching facturas:')
    return apiError('Error fetching facturas', 500)
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole(['ADMIN', 'CONTADOR'], authResult)
  if (roleCheck instanceof Response) return roleCheck
  try {
    const body = await request.json()
    const parsed = FacturaCreateSchema.safeParse(body)
    if (!parsed.success) {
      return apiError(formatZodError(parsed.error), 400)
    }
    const { pedidoId, clienteId } = parsed.data

    const empresaSnapshot = await getFacturaEmpresaSnapshot()

    const factura = await withAdvisoryLock<Factura>('SECUENCIA', 'factura', async (tx) => {
      const pedido = await tx.pedido.findUnique({
        where: { id: pedidoId },
        include: { cliente: true, factura: true, negocio: { select: negocioIdentidadSelect } },
      })

      if (!pedido) {
        throw new Error('Pedido no encontrado')
      }

      if (pedido.factura) {
        throw new Error('El pedido ya tiene una factura')
      }

      if (pedido.clienteId !== clienteId) {
        throw new Error('CLIENTE_NO_COINCIDE')
      }

      const nextNum = await getNextNumero(tx, { model: 'factura', field: 'numero' })

      return tx.factura.create({
        data: {
          numero: `FAC-${nextNum.toString().padStart(5, '0')}`,
          clienteId,
          negocioId: negocioIdParaFactura(clienteId, pedido),
          pedidoId,
          subtotal: pedido.total,
          total: pedido.total,
          saldo: pedido.total,
          ...empresaSnapshot,
        },
      })
    })

    logAudit({
      entidad: 'Factura',
      registroId: factura.id,
      accion: 'CREATE',
      datos: { numero: factura.numero, pedidoId, total: Number(factura.total) },
      usuarioId: (authResult.user as { id?: string } | undefined)?.id,
    })

    return apiSuccess({ factura }, 201)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown'
    if (message === 'Pedido no encontrado') {
      return apiError('Pedido no encontrado', 404)
    }
    if (message === 'El pedido ya tiene una factura') {
      return apiError('El pedido ya tiene una factura', 409)
    }
    if (message === 'CLIENTE_NO_COINCIDE') {
      return apiError('El cliente del body no coincide con el cliente del pedido', 400)
    }
    logger.error({ err: message }, 'Error creating factura:')
    return apiError('Error creating factura', 500)
  }
}
