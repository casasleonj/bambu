/**
 * #1224: para el cierre del embarque, lo que el repartidor ya recibió en la calle (por entrega) y lo que cada cliente
 * debía de antes (para mostrar el reparto si el cobro se registra en el cierre). Es una lectura: no cambia nada.
 * Solo quien cierra embarques (ADMIN, ASISTENTE) puede leerla.
 */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireRole, requireOwnership } from '@/lib/auth-check'
import { ROLES } from '@/lib/constants'
import { apiSuccess, apiError } from '@/lib/api-response'
import { leerDeudasRuta, repartoEnRutaActivo } from '@/lib/cobro-ruta-deudas'
import { leerRecibidoMision } from '@/lib/cierre-recibido-ruta'
import { leerEntregadoMisionesAnteriores, leerEntregadoPedidosSoltados } from '@/lib/entregado-misiones-anteriores'
import { logger } from '@/lib/logger'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const authResult = await requireAuth()
  if (authResult instanceof Response) return authResult
  const roleCheck = await requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)
  if (roleCheck instanceof Response) return roleCheck
  const { id } = await params
  const session = authResult as { user?: { id?: string; role?: string } }
  if (!(await requireOwnership('embarque', id, { id: session.user?.id || '', role: session.user?.role }))) {
    return apiError('Forbidden', 403)
  }
  try {
    const pedidos = await prisma.pedido.findMany({
      where: { embarqueId: id },
      select: { id: true, clienteId: true, fecha: true, numero: true, entregaOfflineId: true,
        estado: true, estadoEntrega: true,
        cPacaAguaEnt: true, cPacaHieloEnt: true, cBotellonFabEnt: true, cBotellonDomEnt: true, cBolsaAguaEnt: true, cBolsaHieloEnt: true },
    })
    const recibido = await leerRecibidoMision(prisma, id, pedidos)
    // Deudas solo de pedidos que el cierre todavía puede cobrar (los anulados no van en el cierre).
    const cobrables = pedidos.filter((p) => !['ANULADO', 'CANCELADO'].includes(p.estadoEntrega) && !['ANULADO', 'CANCELADO'].includes(p.estado))
    const deudas = repartoEnRutaActivo() ? await leerDeudasRuta(cobrables) : {}
    // #447: lo que cada pedido ya traía de misiones anteriores; la pantalla no lo cuenta como de esta misión.
    const previas = Object.fromEntries(await leerEntregadoMisionesAnteriores(prisma, id, pedidos))
    // QA ronda 4 (R4.2): lo que se llevaron los pedidos que una entrega parcial en la calle soltó de este embarque.
    const soltados = await leerEntregadoPedidosSoltados(prisma, id, pedidos.map((p) => p.id))
    return apiSuccess({ recibido, deudas, reparto: repartoEnRutaActivo(), previas, soltados })
  } catch (error) {
    logger.error({ err: error, embarqueId: id }, 'Error leyendo lo recibido en ruta para el cierre')
    return apiError('No se pudo leer lo recibido en ruta')
  }
}
