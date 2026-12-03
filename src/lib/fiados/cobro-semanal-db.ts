/**
 * #1060 · D10 fase 4: aplica el plan del cobro semanal (crear tarea al día 7, escalar al día 14).
 * Solo escribe TareaCobroFiado. Nunca cambia saldos, pedidos ni deudas de trabajador.
 * Idempotente: la tabla tiene pedidoId único y el plan no repite acciones ya hechas.
 */
import type { PrismaClient } from '@prisma/client'
import { leerExigibles } from '@/lib/entregas-exigibles-db'
import { planificarCobroFiados, type TareaExistente } from './planificar-cobro-d10'

export interface ResultadoCobroSemanal { creadas: number; escaladas: number }

export async function sincronizarTareasCobro(db: PrismaClient, ahora: Date): Promise<ResultadoCobroSemanal> {
  const pedidos = await db.pedido.findMany({
    where: {
      promesaPagoFecha: { lt: ahora },
      estadoEntrega: 'ENTREGADO',
      estadoPago: { notIn: ['PAGADO', 'ANTICIPADO', 'ANULADO'] },
    },
    select: { id: true, promesaPagoFecha: true, entregadoPorId: true },
  })
  if (!pedidos.length) return { creadas: 0, escaladas: 0 }

  const exigibles = await leerExigibles(db, { id: { in: pedidos.map(p => p.id) } })
  const existentes = await db.tareaCobroFiado.findMany({
    where: { pedidoId: { in: pedidos.map(p => p.id) } },
    select: { pedidoId: true, estado: true },
  })
  const tareas: TareaExistente[] = existentes.map(t => ({ pedidoId: t.pedidoId, estado: t.estado as TareaExistente['estado'] }))
  const acciones = planificarCobroFiados(
    pedidos.flatMap(p => p.promesaPagoFecha ? [{ pedidoId: p.id, vencimiento: p.promesaPagoFecha, saldoExigible: exigibles.get(p.id) ?? 0 }] : []),
    tareas, ahora,
  )
  const dueno = new Map(pedidos.map(p => [p.id, p.entregadoPorId]))
  let creadas = 0
  let escaladas = 0
  for (const a of acciones) {
    if (a.tipo === 'CREAR_TAREA') {
      await db.tareaCobroFiado.upsert({
        where: { pedidoId: a.pedidoId },
        create: { pedidoId: a.pedidoId, vencimientoRef: a.vencimientoRef, duenoTrabajadorId: dueno.get(a.pedidoId) ?? null, avisadaAt: ahora },
        update: {},
      })
      creadas++
    } else {
      // Si aún no existía la tarea (promesa ya de 14 días al activar la función), se crea escalada.
      await db.tareaCobroFiado.upsert({
        where: { pedidoId: a.pedidoId },
        create: { pedidoId: a.pedidoId, vencimientoRef: pedidos.find(p => p.id === a.pedidoId)!.promesaPagoFecha!, duenoTrabajadorId: dueno.get(a.pedidoId) ?? null, avisadaAt: ahora, estado: 'ESCALADA', escaladaAt: ahora },
        update: { estado: 'ESCALADA', escaladaAt: ahora },
      })
      escaladas++
    }
  }
  return { creadas, escaladas }
}
