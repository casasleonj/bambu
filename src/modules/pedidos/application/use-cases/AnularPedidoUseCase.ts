/**
 * AnularPedidoUseCase.
 */

import { pedidosConConciliacion865, CONCILIACION_865_PROTEGIDA } from '@/lib/fiado-conciliacion-guardas-865'
import { getNextNumero } from '@/lib/sequence'
import { revertirCreditoDelPedido } from '../services/saldo-favor-excedente.service'
import { logAudit } from '@/lib/audit'
import { evidenciaDemanda } from '@/lib/pedidos-cambios-demanda'
import { registrarReversionPedido } from '@/lib/receivable-entry'
import { restituirBonoPedidoAnulado } from '@/lib/bono-saldo-favor'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { startOfDayBogota } from '@/lib/dates'
import { evaluarAnulacion, exigirReglasAnulacion, pedidosQueSeAnularian, registrarDecisionAnulacion } from '@/lib/anulacion-comision'
import { PedidoId } from '../../domain/value-objects/PedidoId'
import type { IPedidoRepository } from '../../domain/repositories/IPedidoRepository'
import type { IFacturaRepository } from '../../domain/repositories/IFacturaRepository'
import type { INotaCreditoRepository } from '../../domain/repositories/INotaCreditoRepository'
import type { ITransactionManager, TransactionClient } from '../../infrastructure/transactions/PrismaTransactionManager'
import type { Pedido } from '../../domain/entities/Pedido'
import type { AnularPedidoInput } from '../dto'
import { PedidoDTOMapper } from '../dto/PedidoDTOMapper'

export class AnularPedidoUseCase {
  constructor(
    private pedidoRepo: IPedidoRepository,
    private facturaRepo: IFacturaRepository,
    private notaCreditoRepo: INotaCreditoRepository,
    private txManager: ITransactionManager,
  ) {}

  async execute(input: AnularPedidoInput): Promise<{ pedido: import('../dto').PedidoResumenDTO; deduped?: boolean; hijosAnulados: number; hijosIds: string[]; saldoFavorRevertido?: number; saldoFavorYaUsado?: number; saldoFavorCliente?: number; saldoFavorBonoRestituido?: number; comisionPorRevisar?: number }> {
    // FASE 0 (ADR-CONCURRENCIA-001): lock `SECUENCIA:notaCredito`. La NC se
    // genera con getNextNumero(model:'notaCredito') MAX+1, por lo que exige
    // serialización global de la numeración. Resuelve la colisión histórica
    // NC=8 vs producción=8 (keyspace fijo agotado). En FASE 8, con secuencia
    // atómica, se refina a `PEDIDO:{pedidoId}` + `SECUENCIA:notaCredito`.
    return this.txManager.executeWithLock('SECUENCIA', 'notaCredito', async (tx) => {
      const pedido = await this.pedidoRepo.findById(PedidoId.from(input.pedidoId), tx)
      if (!pedido) throw new Error('PEDIDO_NOT_FOUND')

      // FASE 1 (ADR-IDEMPOTENCIA-001): dedup por clave idempotente persistida.
      if (input.offlineId && pedido.anulacionOfflineId === input.offlineId) {
        return {
          pedido: PedidoDTOMapper.toResumen(pedido),
          deduped: true,
          hijosAnulados: 0,
          hijosIds: [],
        }
      }

      // FIX F-N21 (hallazgo 2): dedup por estado ANULADO DENTRO del
      // lock. Antes el dedup estaba en la route (fuera del lock),
      // dos requests idénticos pasaban el check y el segundo recibía
      // 400 'YA_ANULADO' en vez de un 200 idempotente. Ahora: el
      // use case retorna { deduped: true } sin hacer trabajo.
      if (pedido.estadoEntrega.get() === 'ANULADO') {
        return {
          pedido: PedidoDTOMapper.toResumen(pedido),
          deduped: true,
          hijosAnulados: 0,
          hijosIds: [],
        }
      }

      // #1029 HU-05: antes de tocar nada, qué afecta esta anulación (días cerrados y comisiones), con el
      // mismo cálculo que cierre y nómina. El lock del día de hoy la serializa con pagos de comisión y el cierre.
      await acquireAdvisoryLockTx(tx, 'CIERRE', startOfDayBogota().toISOString())
      // #865 B3: el veto histórico precede al cálculo costoso de comisiones. Su
      // ámbito incluye la cascada de entregados y conserva ambos locks; la
      // segunda guarda sigue revisando el conjunto efectivo de la evaluación.
      const idsProtegidos = await pedidosQueSeAnularian(tx, pedido.id.get())
      if (await pedidosConConciliacion865(tx, idsProtegidos)) throw new Error(CONCILIACION_865_PROTEGIDA)
      const evaluacion = await evaluarAnulacion(tx, pedido.id.get())
      if (await pedidosConConciliacion865(tx, evaluacion.pedidoIds)) throw new Error(CONCILIACION_865_PROTEGIDA)
      exigirReglasAnulacion(evaluacion, { rol: input.actorRol, motivo: input.motivo, token: input.impactoToken, decision: input.decisionComision })

      const { updated, revertido: revertidoRaiz, yaUsado: yaUsadoRaiz, bonoRestituido: bonoRaiz } = await this.aplicar(tx, pedido, 'ANULAR', input.motivo, input.offlineId, input.actorId)
      let saldoFavorRevertido = revertidoRaiz
      let saldoFavorYaUsado = yaUsadoRaiz
      let saldoFavorBonoRestituido = bonoRaiz

      // Decisión PO (#367): anular un pedido anula también sus pedidos hijos
      // (`pedidoOrigenId`: entrega parcial / nueva demanda), en cascada por todo
      // el árbol y en la MISMA tx. Cada hijo sigue la regla que le corresponde
      // por estado: ENTREGADO → anular; aún no entregado → cancelar (el dominio
      // solo permite anular ENTREGADOS). Los ya ANULADO/CANCELADO se saltan.
      // La clave idempotente (offlineId) es única en BD: solo la lleva la raíz.
      const hijosIds: string[] = []
      const visitados = new Set<string>([pedido.id.get()])
      const pendientes = [pedido.id.get()]
      while (pendientes.length > 0) {
        const padreId = pendientes.shift() as string
        const hijos = await this.pedidoRepo.findMany({ pedidoOrigenId: padreId }, undefined, tx)
        for (const hijo of hijos) {
          const hijoId = hijo.id.get()
          if (visitados.has(hijoId)) continue
          visitados.add(hijoId)
          pendientes.push(hijoId)
          if (hijo.estadoEntrega.isTerminal()) continue
          const modo = hijo.puedeAnular() ? 'ANULAR' : 'CANCELAR'
          const r = await this.aplicar(tx, hijo, modo, input.motivo ? `${input.motivo} (cascada de #${pedido.numero})` : undefined, undefined, input.actorId)
          saldoFavorRevertido = (Math.round(saldoFavorRevertido * 100) + Math.round(r.revertido * 100)) / 100
          saldoFavorYaUsado = (Math.round(saldoFavorYaUsado * 100) + Math.round(r.yaUsado * 100)) / 100
          saldoFavorBonoRestituido = (Math.round(saldoFavorBonoRestituido * 100) + Math.round(r.bonoRestituido * 100)) / 100
          hijosIds.push(hijoId)
        }
      }

      // #1029 HU-05: la decisión y lo pagado que deja de corresponder quedan en la misma transacción.
      const { porRevisar } = await registrarDecisionAnulacion(tx, evaluacion, { motivo: input.motivo ?? '', decision: input.decisionComision, actorId: input.actorId })

      // Lo que el cliente tiene ahora, para que el aviso diga el saldo final sin otra consulta.
      const saldoFavorCliente = saldoFavorRevertido > 0 || saldoFavorYaUsado > 0 || saldoFavorBonoRestituido > 0
        ? Number((await tx.cliente.findUnique({ where: { id: pedido.clienteId }, select: { saldoFavor: true } }))?.saldoFavor ?? 0)
        : undefined

      return {
        pedido: PedidoDTOMapper.toResumen(updated), hijosAnulados: hijosIds.length, hijosIds,
        ...(saldoFavorRevertido > 0 ? { saldoFavorRevertido } : {}),
        ...(saldoFavorYaUsado > 0 ? { saldoFavorYaUsado } : {}),
        ...(saldoFavorBonoRestituido > 0 ? { saldoFavorBonoRestituido } : {}),
        ...(saldoFavorCliente !== undefined ? { saldoFavorCliente } : {}),
        ...(porRevisar > 0 ? { comisionPorRevisar: porRevisar } : {}),
      }
    })
  }

  /**
   * Anula (ENTREGADO) o cancela (no entregado) UN pedido dentro de la tx:
   * actualiza el pedido, compensa la cartera, anula su factura y emite la nota
   * de crédito si hubo cobros. Compartido por la raíz y por cada hijo.
   */
  private async aplicar(
    tx: TransactionClient,
    pedido: Pedido,
    modo: 'ANULAR' | 'CANCELAR',
    motivo?: string,
    offlineId?: string,
    actorId?: string,
  ) {
    // #853: demanda pendiente que retira una cancelación en cascada (anular no retira demanda: ya estaba entregado).
    const demandaAntes = pedido.items.map((i) => ({ producto: i.producto as string, cantidad: i.cantPedido + i.cantRegaloPedido }))
    const demandaDespues = pedido.items.map((i) => ({ producto: i.producto as string, cantidad: i.cantidadFisicaEntregada }))
    const { tuvoPagos, totalPagado } = modo === 'ANULAR' ? pedido.anular(offlineId) : pedido.cancelar()

    const updated = await this.pedidoRepo.update(pedido, tx)

    // ADR-CORRECCION-MONETARIA-001 D.4 (cierra F7): las filas `Pago` NO se
    // borran (hecho histórico); se compensa la proyección de cartera con una
    // `ReceivableEntry` tipo REVERSION por el neto pendiente, en la MISMA tx.
    // El helper es no-op si no hay nada proyectado (pago vía cierre/import).
    const montoRevertido = await registrarReversionPedido(tx, {
      pedidoId: pedido.id.get(),
      clienteId: pedido.clienteId,
      saldoResultante: Number(updated.saldo.toDecimal()),
    })

    // FIX H-21: la anulación de factura es parte de la misma transacción.
    await this.facturaRepo.anularByPedidoId(pedido.id.get(), tx)

    // Nota crédito si hubo cobros. FIX: usar totalPagado (lo efectivamente
    // cobrado), no updated.total que puede incluir fiado no pagado.
    if (tuvoPagos) {
      const nextNum = await getNextNumero(tx, { model: 'notaCredito' })
      await this.notaCreditoRepo.create({
        numero: `NC-${nextNum.toString().padStart(5, '0')}`,
        pedidoId: pedido.id.get(),
        monto: totalPagado,
        motivo: motivo || (modo === 'ANULAR' ? 'ANULADO' : 'CANCELADO'),
      }, tx)
    }

    // #577: anular significa anular. El crédito que este pedido pasó a saldo a favor se resta (lo que el
    // cliente aún tiene); lo que ya gastó en otros pedidos no se toca y se informa. La nota de crédito
    // sigue siendo solo por lo pagado en el pedido: subirla restaría dos veces las ventas en el cierre.
    const { revertido, yaUsado } = await revertirCreditoDelPedido(tx, {
      pedidoId: pedido.id.get(),
      clienteId: pedido.clienteId,
      origen: modo === 'ANULAR' ? 'ANULACION' : 'CANCELACION',
      motivo: motivo || (modo === 'ANULAR' ? 'ANULADO' : 'CANCELADO'),
      actorId: actorId ?? '',
    })

    const bonoRestituido = await restituirBonoPedidoAnulado(tx, pedido.id.get(), pedido.clienteId)

    await logAudit({
      entidad: 'Pedido',
      registroId: pedido.id.get(),
      accion: 'UPDATE',
      datos: { motivo, modo, ...(modo === 'ANULAR' ? evidenciaDemanda('ANULACION') : evidenciaDemanda('CANCELACION', { antes: demandaAntes, despues: demandaDespues })), notaCredito: tuvoPagos, reversion: montoRevertido, ...(revertido > 0 ? { saldoFavorRevertido: revertido } : {}), ...(yaUsado > 0 ? { saldoFavorYaUsado: yaUsado } : {}), ...(bonoRestituido > 0 ? { saldoFavorBonoRestituido: bonoRestituido } : {}) },
    }, tx)

    return { updated, revertido, yaUsado, bonoRestituido }
  }
}
