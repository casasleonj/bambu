/**
 * CancelarPedidoUseCase.
 */

import { getNextNumero } from '@/lib/sequence'
import { revertirCreditoDelPedido } from '../services/saldo-favor-excedente.service'
import { logAudit } from '@/lib/audit'
import { evidenciaDemanda } from '@/lib/pedidos-cambios-demanda'
import { registrarReversionPedido } from '@/lib/receivable-entry'
import { restituirBonoPedidoAnulado } from '@/lib/bono-saldo-favor'
import { PedidoId } from '../../domain/value-objects/PedidoId'
import type { IPedidoRepository } from '../../domain/repositories/IPedidoRepository'
import type { IFacturaRepository } from '../../domain/repositories/IFacturaRepository'
import type { INotaCreditoRepository } from '../../domain/repositories/INotaCreditoRepository'
import type { ITransactionManager } from '../../infrastructure/transactions/PrismaTransactionManager'
import type { CancelarPedidoInput } from '../dto'
import { PedidoDTOMapper } from '../dto/PedidoDTOMapper'

export class CancelarPedidoUseCase {
  constructor(
    private pedidoRepo: IPedidoRepository,
    private facturaRepo: IFacturaRepository,
    private notaCreditoRepo: INotaCreditoRepository,
    private txManager: ITransactionManager,
  ) {}

  async execute(input: CancelarPedidoInput): Promise<{ pedido: import('../dto').PedidoResumenDTO; deduped?: boolean; saldoFavorRevertido?: number; saldoFavorYaUsado?: number; saldoFavorCliente?: number; saldoFavorBonoRestituido?: number }> {
    // FASE 0 (ADR-CONCURRENCIA-001): lock `SECUENCIA:notaCredito` (paridad con
    // AnularPedidoUseCase). La NC se genera con MAX+1 → serialización global.
    return this.txManager.executeWithLock('SECUENCIA', 'notaCredito', async (tx) => {
      const pedido = await this.pedidoRepo.findById(PedidoId.from(input.pedidoId), tx)
      if (!pedido) throw new Error('PEDIDO_NOT_FOUND')

      // FASE 1 (ADR-IDEMPOTENCIA-001): dedup por clave idempotente persistida.
      if (input.offlineId && pedido.cancelacionOfflineId === input.offlineId) {
        return {
          pedido: PedidoDTOMapper.toResumen(pedido),
          deduped: true,
        }
      }

      // FIX: dedup por estado CANCELADO DENTRO del lock. Paridad con
      // AnularPedidoUseCase (F-N21): si ya está cancelado, retornar
      // idempotente en vez de re-ejecutar el flujo de NC/factura.
      if (pedido.estadoEntrega.get() === 'CANCELADO') {
        return {
          pedido: PedidoDTOMapper.toResumen(pedido),
          deduped: true,
        }
      }

      // FIX CRITICAL (C-BIZ-1): cancelar() now returns tuvoPagos and totalPagado.
      // Previously, pedido.total was reset to 0 inside cancelar(), causing the NC
      // to be created with monto=0 (customer lost refund silently).
      // #853: la demanda pendiente que se retira, con su momento. Se lee ANTES de cancelar.
      const demandaAntes = pedido.items.map((i) => ({ producto: i.producto as string, cantidad: i.cantPedido + i.cantRegaloPedido }))
      const demandaDespues = pedido.items.map((i) => ({ producto: i.producto as string, cantidad: i.cantidadFisicaEntregada }))
      const { tuvoPagos, totalPagado } = pedido.cancelar(input.offlineId)
      // ADR-CIERRE-002 §2 (decisión del PO 2026-10-24): un pedido cancelado deja de
      // formar parte del embarque, para que el cierre no lo vea como pendiente ni
      // lo cierre como entregado (#448).
      pedido.liberarEmbarque()

      const updated = await this.pedidoRepo.update(pedido, tx)

      // ADR-CORRECCION-MONETARIA-001 D.4 (cierra F7): compensa la proyección de
      // cartera con una `ReceivableEntry` tipo REVERSION por el neto pendiente,
      // en la MISMA tx. No-op si no había nada proyectado.
      const montoRevertido = await registrarReversionPedido(tx, {
        pedidoId: pedido.id.get(),
        clienteId: pedido.clienteId,
        saldoResultante: Number(updated.saldo.toDecimal()),
      })

      // Anular factura (DENTRO de la tx)
      // FIX F-N8: pasar `tx` como 2do arg para que la anulación de la
      // factura sea parte de la MISMA transacción que el update del
      // pedido y la creación de la NC. Antes, la factura se anulaba
      // en una tx separada (porque `tx` era undefined y se usaba el
      // cliente global). Si la tx outer hacía rollback (error de red,
      // P2034 en Serializable, validación posterior), la factura YA
      // estaba anulada → estado inconsistente: pedido activo, factura
      // anulada, NC creada.
      await this.facturaRepo.anularByPedidoId(pedido.id.get(), tx)

      // Create nota crédito if there were payments.
      // FIX: usar totalPagado (lo efectivamente cobrado), no totalOriginal
      // que puede incluir fiado no pagado.
      if (tuvoPagos) {
        const nextNum = await getNextNumero(tx, { model: 'notaCredito' })
        await this.notaCreditoRepo.create({
          numero: `NC-${nextNum.toString().padStart(5, '0')}`,
          pedidoId: pedido.id.get(),
          monto: totalPagado,
          motivo: input.motivo || 'CANCELADO',
        }, tx)
      }

      // #577: lo que este pedido pasó a saldo a favor se resta (lo que el cliente aún tenga); ver AnularPedidoUseCase.
      const { revertido, yaUsado } = await revertirCreditoDelPedido(tx, {
        pedidoId: pedido.id.get(),
        clienteId: pedido.clienteId,
        origen: 'CANCELACION',
        motivo: input.motivo || 'CANCELADO',
        actorId: input.actorId ?? '',
      })

      const bonoRestituido = await restituirBonoPedidoAnulado(tx, pedido.id.get(), pedido.clienteId)

      await logAudit({
        entidad: 'Pedido',
        registroId: pedido.id.get(),
        accion: 'UPDATE',
        datos: { motivo: input.motivo, estado: updated.estadoEntrega.get(), ...evidenciaDemanda('CANCELACION', { antes: demandaAntes, despues: demandaDespues }), notaCredito: tuvoPagos, reversion: montoRevertido, ...(revertido > 0 ? { saldoFavorRevertido: revertido } : {}), ...(yaUsado > 0 ? { saldoFavorYaUsado: yaUsado } : {}), ...(bonoRestituido > 0 ? { saldoFavorBonoRestituido: bonoRestituido } : {}) },
      }, tx)

      const saldoFavorCliente = revertido > 0 || yaUsado > 0 || bonoRestituido > 0
        ? Number((await tx.cliente.findUnique({ where: { id: pedido.clienteId }, select: { saldoFavor: true } }))?.saldoFavor ?? 0)
        : undefined

      return {
        pedido: PedidoDTOMapper.toResumen(updated),
        ...(revertido > 0 ? { saldoFavorRevertido: revertido } : {}),
        ...(yaUsado > 0 ? { saldoFavorYaUsado: yaUsado } : {}),
        ...(bonoRestituido > 0 ? { saldoFavorBonoRestituido: bonoRestituido } : {}),
        ...(saldoFavorCliente !== undefined ? { saldoFavorCliente } : {}),
      }
    })
  }
}
