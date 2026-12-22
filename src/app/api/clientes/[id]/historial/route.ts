import { clienteIdDeLectura } from '@/lib/clientes-unificacion'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { leerSaldoFavorCliente } from '@/lib/saldo-favor-cliente'
import { tituloMovimientoSaldoFavor } from '@/lib/saldo-favor-textos'
import { apiSuccess, apiError } from '@/lib/api-response'
import { getPaginationParams, getPrismaPagination } from '@/lib/pagination'
import { formatCurrency } from '@/lib/utils'
import { notaDeCobroCreacion } from '@/lib/cobro-creacion-nota'
import type { TimelineEvent } from '@/app/(app)/clientes/clientes-client/types'

function getDesdeDate(meses: string | null): Date | undefined {
  if (meses === 'todo' || meses === 'all') return undefined
  const n = meses ? parseInt(meses, 10) : 12
  if (isNaN(n) || n <= 0) return undefined
  const d = new Date()
  d.setMonth(d.getMonth() - n)
  d.setHours(0, 0, 0, 0)
  return d
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const { id: solicitado } = await params
  // #696: el saldo a favor del cliente lo ven los mismos roles que su endpoint propio.
  const veSaldoFavor = !(await requireRole([ROLES.ADMIN, ROLES.ASISTENTE, ROLES.CONTADOR], authResult) instanceof Response)

  const { searchParams } = new URL(request.url)
  const meses = searchParams.get('meses')
  const pagination = getPaginationParams(searchParams)
  const desde = getDesdeDate(meses)

  const fechaFilter = desde ? { gte: desde } : undefined

  try {
    const id = await clienteIdDeLectura(prisma, solicitado)
    const originales = await prisma.clienteUnificacion.findMany({ where: { destinoId: id }, select: { origenId: true } })
    const idsHistoricos = [id, ...originales.map(a => a.origenId)]
    const [pedidos, facturas, casos, notasCredito, auditoria, embarques, correcciones, cobrosCreacion] = await Promise.all([
      prisma.pedido.findMany({
        where: { clienteId: id, ...(fechaFilter ? { fecha: fechaFilter } : {}) },
        orderBy: { fecha: 'desc' },
        take: 200,
        include: {
          items: true,
          pagos: true,
          factura: { include: { abonos: true } },
          notasCredito: true,
        },
      }),
      prisma.factura.findMany({
        where: { clienteId: id, ...(fechaFilter ? { fecha: fechaFilter } : {}) },
        orderBy: { fecha: 'desc' },
        take: 200,
        // ADR-CORRECCION-MONETARIA-001 D.5: se incluyen las correcciones para
        // anotar el abono como "revertido"; los eventos CORRECCION_ABONO en sí
        // vienen de una query aparte (keyed por `correccion.createdAt`, no por
        // `factura.fecha`) para que una corrección de hoy sobre una factura
        // vieja igual aparezca en la vista de "últimos N meses".
        include: { abonos: { include: { correcciones: true } } },
      }),
      prisma.caso.findMany({
        where: { clienteId: id, ...(fechaFilter ? { createdAt: fechaFilter } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: {
          eventos: {
            orderBy: { createdAt: 'desc' },
            include: { user: { select: { username: true } } },
          },
        },
      }),
      prisma.notaCredito.findMany({
        where: {
          pedido: { clienteId: id },
          ...(fechaFilter ? { fecha: fechaFilter } : {}),
        },
        orderBy: { fecha: 'desc' },
        take: 200,
        include: { pedido: { select: { numero: true } }, factura: { select: { numero: true } } },
      }),
      prisma.historial.findMany({
        where: { entidad: 'Cliente', registroId: { in: idsHistoricos }, ...(fechaFilter ? { fecha: fechaFilter } : {}) },
        orderBy: { fecha: 'desc' },
        take: 200,
      }),
      prisma.embarque.findMany({
        where: { pedidos: { some: { clienteId: id } }, ...(fechaFilter ? { fecha: fechaFilter } : {}) },
        orderBy: { fecha: 'desc' },
        take: 200,
        include: {
          trabajador: { select: { nombre: true } },
          pedidos: {
            where: { clienteId: id },
            select: { id: true, numero: true, estadoEntrega: true },
          },
        },
      }),
      // ADR-CORRECCION-MONETARIA-001 D.5: correcciones de abono del cliente,
      // filtradas por SU PROPIA fecha (`createdAt`), no por la de la factura.
      prisma.correccionAbono.findMany({
        // ADR-002: una corrección puede estar anclada a un abono o, si el pago no tiene abono, al pago del cliente.
        where: { OR: [{ abono: { clienteId: id } }, { pago: { pedido: { clienteId: id } } }], ...(fechaFilter ? { createdAt: fechaFilter } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: {
          abono: { select: { numero: true, factura: { select: { id: true, numero: true } } } },
          pago: { select: { metodo: true, pedido: { select: { numero: true, factura: { select: { id: true } } } } } },
          autorizadoPor: { select: { username: true } },
        },
      }),
      // #1243: cobros hechos al CREAR un pedido (reparto a los fiados más antiguos). Sus pagos comparten el offlineId
      // de la creación; con esto cada pago dice de qué pedido vino el dinero y, en ruta, qué repartidor lo recibió.
      prisma.historial.findMany({
        where: { entidad: 'Pedido', registroId: { in: idsHistoricos }, datos: { contains: '"origen":"CREACION_PEDIDO"' }, ...(fechaFilter ? { fecha: fechaFilter } : {}) },
        orderBy: { fecha: 'desc' },
        take: 500,
        select: { datos: true },
      }),
    ])

    const events: TimelineEvent[] = []

    const numeroPorPedido = new Map(pedidos.map((p) => [p.id, p.numero]))
    const notaCobroCreacion = new Map<string, string>()
    for (const h of cobrosCreacion) {
      const nota = notaDeCobroCreacion(h.datos, numeroPorPedido)
      if (nota) notaCobroCreacion.set(nota.referencia, nota.texto)
    }

    // #696: movimientos del saldo a favor (entradas por cobro, correcciones, anulaciones) con su origen.
    // Si no se pueden leer se avisa (`saldoFavorNoDisponible`): no se muestran como si no hubiera.
    let saldoFavorNoDisponible = false
    if (veSaldoFavor) {
      try {
        const lectura = await leerSaldoFavorCliente(prisma, id, 200, desde)
        for (const m of lectura?.movimientos ?? []) {
          events.push({
            id: `saldofavor-${m.id}`,
            tipo: 'SALDO_FAVOR',
            fecha: m.fecha,
            titulo: tituloMovimientoSaldoFavor(m),
            monto: m.signo * m.monto,
            metadata: { movimiento: m },
          })
        }
      } catch (error) {
        saldoFavorNoDisponible = true
        console.error('[API /clientes/[id]/historial] saldo a favor', error)
      }
    }

    // Pedidos
    for (const p of pedidos) {
      events.push({
        id: `pedido-${p.id}`,
        tipo: 'PEDIDO',
        fecha: p.fecha.toISOString(),
        titulo: `Pedido #${p.numero}`,
        descripcion: p.items?.map(i => `${i.cantPedido} ${i.producto}`).join(', ') || undefined,
        monto: Number(p.total),
        estado: p.estadoEntrega || p.estado,
        numero: p.numero,
        link: `/pedidos?openPedido=${p.id}`,
        metadata: { saldo: Number(p.saldo), totalPagado: Number(p.totalPagado) },
      })

      for (const pago of p.pagos || []) {
        events.push({
          id: `pago-${pago.id}`,
          tipo: 'PAGO',
          fecha: pago.createdAt.toISOString(),
          titulo: `Pago de Pedido #${p.numero}`,
          monto: Number(pago.monto),
          metodo: pago.metodo,
          numero: p.numero,
          link: `/pedidos?openPedido=${p.id}`,
          ...(pago.offlineId && notaCobroCreacion.has(pago.offlineId) ? { descripcion: notaCobroCreacion.get(pago.offlineId) } : {}),
        })
      }

      for (const nc of p.notasCredito || []) {
        events.push({
          id: `nc-${nc.id}`,
          tipo: 'NOTA_CREDITO',
          fecha: nc.fecha.toISOString(),
          titulo: `Nota de Crédito #${nc.numero}`,
          descripcion: nc.motivo,
          monto: Number(nc.monto),
          numero: nc.numero,
          link: `/pedidos?openPedido=${p.id}`,
        })
      }
    }

    // Facturas
    for (const f of facturas) {
      events.push({
        id: `factura-${f.id}`,
        tipo: 'FACTURA',
        fecha: f.fecha.toISOString(),
        titulo: `Factura #${f.numero}`,
        monto: Number(f.total),
        estado: f.estado,
        numero: f.numero,
        link: `/facturas?openFactura=${f.id}`,
        metadata: { saldo: Number(f.saldo), montoPagado: Number(f.montoPagado) },
      })

      for (const abono of f.abonos || []) {
        const revertido = (abono.correcciones || []).reduce((s, c) => s + Number(c.montoRevertido), 0)
        events.push({
          id: `abono-${abono.id}`,
          tipo: 'ABONO',
          fecha: abono.fecha.toISOString(),
          titulo: `Abono Factura #${f.numero}`,
          descripcion:
            revertido > 0
              ? `Revertido ${formatCurrency(revertido)} · neto ${formatCurrency(Number(abono.monto) - revertido)}`
              : undefined,
          monto: Number(abono.monto),
          metodo: abono.metodoPago,
          numero: f.numero,
          link: `/facturas?openFactura=${f.id}`,
        })
      }
    }

    // ADR-CORRECCION-MONETARIA-001 D.5: correcciones como eventos propios.
    for (const c of correcciones) {
      events.push({
        id: `correccion-${c.id}`,
        tipo: 'CORRECCION_ABONO',
        fecha: c.createdAt.toISOString(),
        titulo: `Corrección ${c.numero} — ${c.tipo}`,
        descripcion: c.motivo,
        monto: -Number(c.montoRevertido),
        numero: c.numero,
        link: (() => {
          const facturaId = c.abono?.factura?.id ?? c.pago?.pedido?.factura?.id
          return facturaId ? `/facturas?openFactura=${facturaId}` : undefined
        })(),
        metadata: {
          // Ancla de la corrección: el abono, o el pago cuando este no tiene abono (ADR-002).
          abono: c.abono?.numero ?? (c.pago ? `Pago ${c.pago.metodo} · pedido #${c.pago.pedido.numero}` : null),
          autorizadoPor: c.autorizadoPor?.username ?? null,
          responsibilityCaseId: c.responsibilityCaseId ?? null,
        },
      })
    }

    // Casos
    for (const c of casos) {
      events.push({
        id: `caso-${c.id}`,
        tipo: 'CASO',
        fecha: c.createdAt.toISOString(),
        titulo: c.titulo,
        descripcion: c.descripcion || undefined,
        estado: c.status,
        numero: c.id.slice(0, 8),
        link: `/casos`,
        metadata: { severidad: c.severidad, eventos: c.eventos?.length || 0 },
      })
    }

    // Notas de crédito fallback
    for (const nc of notasCredito) {
      if (!events.find(e => e.id === `nc-${nc.id}`)) {
        events.push({
          id: `nc-${nc.id}`,
          tipo: 'NOTA_CREDITO',
          fecha: nc.fecha.toISOString(),
          titulo: `Nota de Crédito #${nc.numero}`,
          descripcion: nc.motivo,
          monto: Number(nc.monto),
          numero: nc.numero,
          link: nc.pedidoId ? `/pedidos?openPedido=${nc.pedidoId}` : undefined,
        })
      }
    }

    // Embarques
    for (const e of embarques) {
      const pedidosCliente = e.pedidos || []
      const entregados = pedidosCliente.filter(p => p.estadoEntrega === 'ENTREGADO').length
      const descripcion = pedidosCliente.length === 1
        ? `Pedido #${pedidosCliente[0].numero}`
        : `${pedidosCliente.length} pedidos (${entregados} entregados)`
      events.push({
        id: `embarque-${e.id}`,
        tipo: 'EMBARQUE',
        fecha: e.fecha.toISOString(),
        titulo: `Embarque #${e.numeroDia > 0 ? e.numeroDia : e.numero}`,
        descripcion: `${e.trabajador.nombre} · ${descripcion}`,
        estado: e.estado,
        numero: e.numeroDia > 0 ? e.numeroDia : e.numero,
        link: `/embarques/${e.id}`,
        metadata: { repartidor: e.trabajador.nombre, pedidos: pedidosCliente.map(p => p.numero) },
      })
    }

    // Auditoría
    for (const h of auditoria) {
      events.push({
        id: `audit-${h.id}`,
        tipo: 'AUDITORIA',
        fecha: h.fecha.toISOString(),
        titulo: `${h.accion} Cliente`,
        descripcion: h.datos,
        numero: h.id.slice(0, 8),
        metadata: { usuarioId: h.usuarioId },
      })
    }

    events.sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime())

    const total = events.length
    const { skip = 0, take = 20 } = getPrismaPagination(pagination)
    const paginated = events.slice(skip, skip + take)
    const hasMore = skip + take < total

    return apiSuccess({
      events: JSON.parse(JSON.stringify(paginated)),
      total,
      page: pagination.page || 1,
      pageSize: take,
      hasMore,
      saldoFavorNoDisponible,
    })
  } catch (error) {
    console.error('[API /clientes/[id]/historial]', error)
    return apiError('Error cargando historial', 500)
  }
}
