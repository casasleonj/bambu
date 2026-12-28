import { logAudit } from '@/lib/audit'
import { idConsumoBonoPago, OPERACION_CONSUMO_BONO } from '@/lib/bono-saldo-favor'
/**
 * PrismaPagoRepository.
 */

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { datosConfirmacionInicial, leerMetodosRequierenConfirmacion } from '@/lib/pago-confirmacion'
import type { IPagoRepository } from '../../domain/repositories/IPagoRepository'
import type { PagoData } from '../../domain/types'
import type { TransactionClient } from '../transactions/PrismaTransactionManager'

export class PrismaPagoRepository implements IPagoRepository {
  async findByPedidoId(pedidoId: string, tx?: TransactionClient): Promise<PagoData[]> {
    const client = tx || prisma
    const raw = await client.pago.findMany({
      where: { pedidoId },
    })
    return raw.map(p => ({
      metodo: p.metodo as PagoData['metodo'],
      monto: typeof p.monto === 'number' ? p.monto : (p.monto as { toNumber: () => number }).toNumber(),
    }))
  }

  async createMany(
    pedidoId: string,
    pagos: PagoData[],
    tx?: TransactionClient,
    metodosRequieren?: string[],
    embarqueId?: string | null,
    extras?: { recibidoPorId?: string | null; ocurridoAt?: Date | null; bonoConsumido?: { clienteId: string; usuarioId?: string | null } },
  ): Promise<void> {
    const client = tx || prisma
    if (pagos.length === 0) return
    // ADR-PAGO-REPORTADO-CONFIRMADO-001 §2: clasificación inicial por método, con
    // override configurable. El caller (use case) puede pasar la lista ya
    // resuelta para evitar una lectura de Config dentro de la tx.
    const metodosConfirmacion = metodosRequieren ?? (await leerMetodosRequierenConfirmacion(client))
    const data = pagos.map(p => ({
        pedidoId,
        metodo: p.metodo,
        monto: p.monto,
        // ADR-PAGO-EMBARQUE-CAPTURA-001: contexto de captura (mismo para el batch).
        embarqueId: embarqueId ?? null,
        // Solo la gestión de oficina (#472) los escribe: los pagos normales
        // conservan exactamente la forma de siempre.
        ...(extras
          ? { recibidoPorId: extras.recibidoPorId ?? null, ocurridoAt: extras.ocurridoAt ?? null }
          : {}),
        ...datosConfirmacionInicial(p.metodo, metodosConfirmacion),
      })) as unknown as Prisma.PagoCreateManyInput[]
    if (extras?.bonoConsumido) {
      if (!tx) throw new Error('BONO_TRANSACCION_REQUERIDA')
      // La evidencia del débito debe existir por cada fila persistida, en la
      // misma transacción. No atribuimos débito a los BONO históricos.
      const escritos = await tx.pago.createManyAndReturn({ data, select: { id: true, metodo: true, monto: true } })
      for (const pago of escritos) if (pago.metodo === 'BONO' && Number(pago.monto) > 0) {
        await logAudit({ id: idConsumoBonoPago(pago.id), entidad: 'Pago', registroId: pago.id, accion: 'CREATE',
          usuarioId: extras.bonoConsumido.usuarioId,
          datos: { operacion: OPERACION_CONSUMO_BONO, clienteId: extras.bonoConsumido.clienteId, metodo: 'BONO', monto: Number(pago.monto) },
        }, tx)
      }
    } else await client.pago.createMany({ data })
  }
}
