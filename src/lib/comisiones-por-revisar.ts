import type { Prisma } from '@prisma/client'
import { dayInBogota } from '@/lib/date-helpers'

/**
 * #1029 HU-05 (decisión PO 22-12, «Queda para revisar»): comisión ya pagada de un pedido anulado que
 * no le corresponde al repartidor. Nunca se descuenta sola: el ADMIN la perdona o la pasa a deuda.
 * Pasar a deuda crea una `DeudaTrabajador` que se descuenta con las reglas y autorizaciones de siempre (#569).
 */

export interface ComisionPorRevisarVista {
  id: string
  trabajadorId: string
  trabajador: string
  pedidoId: string
  pedidoNumero: number
  /** Día (Bogotá) de la comisión afectada. */
  dia: string
  monto: number
  origen: 'CAJA' | 'NOMINA'
  motivo: string
  anuladoEn: string
  anuladoPor: string | null
}

export async function listarComisionesPorRevisar(tx: Pick<Prisma.TransactionClient, 'comisionPorRevisar' | 'user'>): Promise<ComisionPorRevisarVista[]> {
  const filas = await tx.comisionPorRevisar.findMany({
    where: { estado: 'PENDIENTE' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { trabajador: { select: { nombre: true } }, pedido: { select: { numero: true } } },
  })
  const userIds = [...new Set(filas.map(f => f.anuladoPorId).filter((x): x is string => !!x))]
  const usuarios = userIds.length ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, nombre: true, username: true } }) : []
  const nombre = new Map(usuarios.map(u => [u.id, u.nombre || u.username]))
  return filas.map(f => ({
    id: f.id, trabajadorId: f.trabajadorId, trabajador: f.trabajador.nombre,
    pedidoId: f.pedidoId, pedidoNumero: f.pedido.numero, dia: dayInBogota(f.dia),
    monto: Number(f.monto), origen: f.origen === 'NOMINA' ? 'NOMINA' : 'CAJA', motivo: f.motivo,
    anuladoEn: f.createdAt.toISOString(), anuladoPor: f.anuladoPorId ? (nombre.get(f.anuladoPorId) ?? null) : null,
  }))
}

export class ResolverComisionError extends Error {
  constructor(public readonly status: number, message: string, public readonly code: string) {
    super(message)
    this.name = 'ResolverComisionError'
  }
}

/** Perdona o pasa a deuda una comisión por revisar. Solo una vez: la fila deja de estar PENDIENTE en la misma transacción. */
export async function resolverComisionPorRevisar(
  tx: Pick<Prisma.TransactionClient, 'comisionPorRevisar' | 'deudaTrabajador' | 'trabajador'>,
  entrada: { id: string; accion: 'PERDONAR' | 'DEUDA'; actorId: string },
): Promise<{ estado: 'PERDONADA' | 'PASADA_A_DEUDA'; deudaId?: string }> {
  const fila = await tx.comisionPorRevisar.findUnique({ where: { id: entrada.id }, include: { pedido: { select: { numero: true } } } })
  if (!fila) throw new ResolverComisionError(404, 'No se encontró esa comisión por revisar.', 'NO_ENCONTRADA')
  if (fila.estado !== 'PENDIENTE') throw new ResolverComisionError(409, 'Esa comisión ya se revisó.', 'YA_RESUELTA')

  let deudaId: string | undefined
  if (entrada.accion === 'DEUDA') {
    const t = await tx.trabajador.findUnique({ where: { id: fila.trabajadorId }, select: { activo: true } })
    if (!t?.activo) throw new ResolverComisionError(409, 'El trabajador está inactivo: no se le puede descontar. Puedes perdonarla.', 'TRABAJADOR_INACTIVO')
    const deuda = await tx.deudaTrabajador.create({ data: {
      createdById: entrada.actorId, trabajadorId: fila.trabajadorId, tipo: 'OTRO',
      montoOriginal: fila.monto, montoPendiente: fila.monto, plazoDias: 1, pedidoId: fila.pedidoId,
      descripcion: `Comisión del pedido #${fila.pedido.numero} (${dayInBogota(fila.dia)}) que no le correspondía: el pedido se anuló.`,
    } })
    deudaId = deuda.id
  }
  const estado = entrada.accion === 'DEUDA' ? 'PASADA_A_DEUDA' as const : 'PERDONADA' as const
  // Condicional sobre PENDIENTE: dos administradores a la vez no resuelven dos veces.
  const r = await tx.comisionPorRevisar.updateMany({
    where: { id: fila.id, estado: 'PENDIENTE' },
    data: { estado, resueltoPorId: entrada.actorId, resueltoAt: new Date(), ...(deudaId ? { deudaId } : {}) },
  })
  if (r.count !== 1) throw new ResolverComisionError(409, 'Esa comisión ya se revisó.', 'YA_RESUELTA')
  return { estado, ...(deudaId ? { deudaId } : {}) }
}
