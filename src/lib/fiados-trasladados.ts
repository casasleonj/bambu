import type { Prisma } from '@prisma/client'

/**
 * #865 F3d: lectura de los fiados trasladados a un trabajador, para la pestaña «Trasladados» de Fiados.
 * Solo lectura: no suma a la deuda del cliente (el pedido ya no tiene saldo exigible por esa parte).
 */
export interface TrasladadoItem {
  pedidoId: string
  numero: number
  fecha: string
  cliente: string
  total: number
  monto: number
  trasladadoAt: string
  motivo: string
  registradoPor: string
  autorizadoPor: string
  trabajadorId: string
  trabajador: string
  /** Lo que el trabajador todavía debe de esa deuda. */
  pendiente: number
  saldada: boolean
}

interface Persona { nombre: string; apellido?: string | null; username?: string }

export interface TrasladadoFila {
  createdAt: Date
  motivo: string
  monto: Prisma.Decimal | number
  pedido: { id: string; numero: number; fecha: Date; total: Prisma.Decimal | number; cliente: { nombre: string; apellido: string | null } }
  trabajador: { id: string; nombre: string; apellido?: string | null }
  deuda: { montoPendiente: Prisma.Decimal | number }
  actor: { nombre: string; apellido: string; username: string }
  autorizador: { nombre: string; apellido: string; username: string }
}

const nombre = (p: Persona): string => [p.nombre, p.apellido].filter(Boolean).join(' ') || p.username || 'Sin nombre'

export function armarTrasladados(filas: TrasladadoFila[]): TrasladadoItem[] {
  return filas.map((f): TrasladadoItem => {
    const pendiente = Number(f.deuda.montoPendiente)
    return {
      pedidoId: f.pedido.id,
      numero: f.pedido.numero,
      fecha: f.pedido.fecha.toISOString(),
      cliente: nombre(f.pedido.cliente),
      total: Number(f.pedido.total),
      monto: Number(f.monto),
      trasladadoAt: f.createdAt.toISOString(),
      motivo: f.motivo,
      registradoPor: nombre(f.actor),
      autorizadoPor: nombre(f.autorizador),
      trabajadorId: f.trabajador.id,
      trabajador: nombre(f.trabajador),
      pendiente,
      saldada: pendiente <= 0,
    }
  })
}
