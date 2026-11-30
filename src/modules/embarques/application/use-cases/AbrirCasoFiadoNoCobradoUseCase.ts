import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { logAudit } from '@/lib/audit'

/**
 * #1060 F4a — abre (una sola vez) el caso de responsabilidad «fiado no cobrado» de un pedido.
 *
 * Es una acción explícita de ADMIN/ASISTENTE: no crea deuda ni mueve saldo. El responsable lo elige
 * quien resuelve el caso (F4b); aquí el caso queda sin trabajador. Idempotente por (tipo, pedido):
 * repetirlo devuelve el mismo caso.
 */

const TIPO = 'FIADO_NO_COBRADO'

export class AbrirCasoFiadoError extends Error {
  constructor(readonly code: 'PEDIDO_NO_ENCONTRADO' | 'PEDIDO_NO_ENTREGADO' | 'PEDIDO_SIN_SALDO') {
    super(code)
  }
}

export interface AbrirCasoFiadoResultado {
  caso: { id: string; estado: string; montoEstimado: number | null; pedidoId: string }
  /** true si el caso ya existía: no se creó nada. */
  deduped: boolean
}

async function leerCaso(pedidoId: string) {
  return prisma.responsibilityCase.findUnique({
    where: { tipo_pedidoId: { tipo: TIPO, pedidoId } },
    select: { id: true, estado: true, montoEstimado: true, pedidoId: true },
  })
}

function aResultado(c: { id: string; estado: string; montoEstimado: Prisma.Decimal | null; pedidoId: string | null }, deduped: boolean): AbrirCasoFiadoResultado {
  return {
    caso: { id: c.id, estado: c.estado, montoEstimado: c.montoEstimado === null ? null : Number(c.montoEstimado), pedidoId: c.pedidoId ?? '' },
    deduped,
  }
}

export class AbrirCasoFiadoNoCobradoUseCase {
  async execute(input: { pedidoId: string; usuarioId: string | null }): Promise<AbrirCasoFiadoResultado> {
    const existente = await leerCaso(input.pedidoId)
    if (existente) return aResultado(existente, true)

    const pedido = await prisma.pedido.findUnique({
      where: { id: input.pedidoId },
      select: {
        id: true, numero: true, saldo: true, estadoEntrega: true, clienteId: true, embarqueId: true,
        cliente: { select: { nombre: true, apellido: true } },
      },
    })
    if (!pedido) throw new AbrirCasoFiadoError('PEDIDO_NO_ENCONTRADO')
    if (pedido.estadoEntrega !== 'ENTREGADO') throw new AbrirCasoFiadoError('PEDIDO_NO_ENTREGADO')
    if (Number(pedido.saldo) <= 0) throw new AbrirCasoFiadoError('PEDIDO_SIN_SALDO')

    const cliente = [pedido.cliente?.nombre, pedido.cliente?.apellido].filter(Boolean).join(' ')
    try {
      const caso = await prisma.responsibilityCase.create({
        data: {
          tipo: TIPO,
          pedidoId: pedido.id,
          clienteId: pedido.clienteId,
          embarqueId: pedido.embarqueId,
          descripcion: `Fiado no cobrado: Pedido #${pedido.numero}${cliente ? ` (${cliente})` : ''}`,
          montoEstimado: pedido.saldo,
        },
        select: { id: true, estado: true, montoEstimado: true, pedidoId: true },
      })
      await logAudit({
        entidad: 'ResponsibilityCase',
        registroId: caso.id,
        accion: 'CREATE',
        usuarioId: input.usuarioId,
        datos: { tipo: TIPO, pedidoId: pedido.id, montoEstimado: Number(pedido.saldo), origen: 'ACCION_EXPLICITA' },
      })
      return aResultado(caso, false)
    } catch (error) {
      // Dos solicitudes a la vez: gana una; la otra devuelve el mismo caso.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const ganador = await leerCaso(input.pedidoId)
        if (ganador) return aResultado(ganador, true)
      }
      throw error
    }
  }
}
