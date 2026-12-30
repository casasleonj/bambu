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
import { ENTREGA_MISION_SIN_EVIDENCIA, MENSAJE_ENTREGA_MISION_SIN_EVIDENCIA, leerEntregasLegadasMisiones, leerHechosPreviasCanonicas, leerEntregadoMisionesAnteriores } from '@/lib/entregado-misiones-anteriores'
import { SalidasMisionService } from '@/modules/embarques/domain/services/salidas-mision.service'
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
        cPacaAguaEnt: true, cPacaHieloEnt: true, cBotellonFabEnt: true, cBotellonDomEnt: true, cBolsaAguaEnt: true, cBolsaHieloEnt: true, items:{select:{cantRegaloPedido:true}} },
    })
    const recibido = await leerRecibidoMision(prisma, id, pedidos)
    // Deudas solo de pedidos que el cierre todavía puede cobrar (los anulados no van en el cierre).
    const cobrables = pedidos.filter((p) => !['ANULADO', 'CANCELADO'].includes(p.estadoEntrega) && !['ANULADO', 'CANCELADO'].includes(p.estado))
    const deudas = repartoEnRutaActivo() ? await leerDeudasRuta(cobrables) : {}
    // #447: lo que cada pedido ya traía de misiones anteriores; la pantalla no lo cuenta como de esta misión.
    const fecha = (await prisma.embarque.findUnique({where:{id},select:{createdAt:true}}))?.createdAt
    const sinRegalo=pedidos.filter(p=>!p.items.some(i=>i.cantRegaloPedido>0))
    const regalo=pedidos.filter(p=>p.items.some(i=>i.cantRegaloPedido>0))
    const proyeccion=(await leerEntregasLegadasMisiones(prisma,[{embarqueId:id,creadaAt:fecha,pedidos:sinRegalo,idsEnEmbarque:pedidos.map(p=>p.id)}],
      false,ids=>leerHechosPreviasCanonicas(prisma,ids))).get(id)!
    if (proyeccion.ambiguos.size && fecha && !await new SalidasMisionService().esModoVivo(prisma,id,fecha))
      return apiError(MENSAJE_ENTREGA_MISION_SIN_EVIDENCIA,409,{code:ENTREGA_MISION_SIN_EVIDENCIA})
    const previas=Object.fromEntries([...proyeccion.previas,...await leerEntregadoMisionesAnteriores(prisma,id,regalo)])
    const soltados=proyeccion.soltados
    return apiSuccess({ recibido, deudas, reparto: repartoEnRutaActivo(), previas, soltados })
  } catch (error) {
    logger.error({ err: error, embarqueId: id }, 'Error leyendo lo recibido en ruta para el cierre')
    return apiError('No se pudo leer lo recibido en ruta')
  }
}
