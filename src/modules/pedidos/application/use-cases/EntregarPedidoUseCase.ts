import { exigiblesActivos } from '@/lib/exigibles-flag'
import { createHash } from 'node:crypto'
/**
 * EntregarPedidoUseCase.
 */

import { logAudit } from '@/lib/audit'
import { PedidoId } from '../../domain/value-objects/PedidoId'
import type { IPedidoRepository } from '../../domain/repositories/IPedidoRepository'
import type { IFacturaRepository } from '../../domain/repositories/IFacturaRepository'
import type { IPagoRepository } from '../../domain/repositories/IPagoRepository'
import type { ITransactionManager, TransactionClient } from '../../infrastructure/transactions/PrismaTransactionManager'
import { registrarReceivableEntry } from '@/lib/receivable-entry'
import { registrarEntregaExigible } from '@/lib/entregas-exigibles-db'
import { CAMPOS_ENTREGA, registrarAcumuladoAlSalir } from '@/lib/entregado-misiones-anteriores'
import { leerMetodosRequierenConfirmacion } from '@/lib/pago-confirmacion'
import { aplicarEntregaConObligacion } from '@/lib/obligacion-guard'
import { CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'
import {
  CAPTURA_ENTREGA_PEDIDO,
  CAPTURA_REGALO_LEGADO,
  claveEventoEntrega,
  embarqueUsaEntregaVivaPorFlag,
} from '@/lib/entrega-fisica-viva'
import type { EntregarPedidoInput, EntregarPedidoResult, EntregaOficinaInput } from '../dto'
import { PedidoDTOMapper } from '../dto/PedidoDTOMapper'
import { Pedido } from '../../domain/entities/Pedido'
import { EntregaOficinaError } from '../../domain/services/entrega-oficina.errors'
import { nominaQueCubre } from '@/lib/nomina-cobertura'
import { todayStringBogota } from '@/lib/dates'
import { diaBogota, validarFechaHechoOficina } from '@/lib/gestion-admin-fecha'
import { RegaloPedidoError } from '../services/regalo-pedido.service'
import { acquireAdvisoryLockTx } from '@/lib/locks'
import { cobroEntregaFifoActivo, cobroRutaFifoActivo } from '@/lib/cobro-entrega-fifo-flag'
import { aplicarCobroEntregaFifo, type CobroEntregaFifoResultado } from '@/lib/cobro-entrega-fifo'
import type { RegaloPedidoItem } from '../../domain/entities/PedidoItem'
import { fijarUsuarioDeCambio } from '@/lib/usuario-transaccion'


const tieneCobro = (input: EntregarPedidoInput): boolean => (input.pagos ?? []).some((p) => p.monto > 0)

/**
 * #1224: entrega del repartidor en ruta: sin la oficina, dentro de un embarque y sin retiro del cliente. El dinero lo
 * recibió el trabajador del embarque; cada Pago lo dice (`recibidoPorId`) además del embarque de captura.
 */
const esCobroRuta = (input: EntregarPedidoInput): boolean =>
  !input.oficina && !input.clienteRetiro && Boolean(input.embarqueId)

/**
 * #1203: la entrega que registra la oficina, con dinero y sin BONO (el BONO consume saldo a favor por su camino
 * propio). #1224: también la del repartidor en ruta (decisión del PO del 13-dic-2026), con su propia bandera.
 */
const cobroRepartible = (input: EntregarPedidoInput): boolean =>
  (input.oficina ? cobroEntregaFifoActivo() : esCobroRuta(input) && cobroRutaFifoActivo()) &&
  tieneCobro(input) && !(input.pagos ?? []).some((p) => p.metodo === 'BONO')

export class EntregarPedidoUseCase {
  constructor(
    private pedidoRepo: IPedidoRepository,
    private facturaRepo: IFacturaRepository,
    private pagoRepo: IPagoRepository,
    private txManager: ITransactionManager,
  ) {}

  async execute(input: EntregarPedidoInput): Promise<EntregarPedidoResult> {
    // FIX F2.4: usar executeWithLock('PEDIDO', ...) en vez de execute sin lock.
    //
    // FIX F-N7: el dedup check ahora está DENTRO del lock.
    // Antes el check estaba en la route (fuera del lock). Dos requests
    // simultáneos podían ambos pasar el check 'estado === ENTREGADO',
    // entrar al use case, y el segundo recibía 'TRANSICION_INVALIDA'
    // con un 400 confuso. El trabajo de upload de foto y validación
    // REQUIERE_FOTO se hacía 2 veces innecesariamente.
    //
    // Ahora: el check corre dentro del lock. Si el pedido ya está
    // ENTREGADO, devolvemos { deduped: true } con el pedido actual.
    // El segundo request no hace trabajo wasted.
    //
    // FASE 0 (ADR-CONCURRENCIA-001): lock `PEDIDO:{pedidoId}`. Tras PR-1 la
    // entrega ya NO crea un pedido hijo (getNextNumero), así que no necesita el
    // lock global de secuencia — solo serializar las transiciones de ESTE
    // pedido (§6 del contrato). El faltante de una entrega parcial vive en el
    // propio pedido.
    // #1203: si el cobro de la oficina puede pagar otras deudas, el orden de candados es el de «Cobrar fiado»:
    // CARTERA del cliente primero y luego PEDIDO; así ambos caminos nunca se esperan en sentidos opuestos. El
    // cliente se lee antes; dentro se comprueba que no cambió (si cambió, el cobro sigue el camino anterior).
    const clienteFifo = cobroRepartible(input)
      ? await this.txManager.execute(async (tx) => (await tx.pedido.findUnique({ where: { id: input.pedidoId }, select: { clienteId: true } }))?.clienteId ?? null)
      : null
    if (clienteFifo && clienteFifo !== CANONICAL_CONSUMIDOR_FINAL_ID) {
      return this.txManager.executeWithLock('CARTERA', clienteFifo, async (tx) => {
        await acquireAdvisoryLockTx(tx, 'PEDIDO', input.pedidoId)
        return this.entregarBajoCandado(tx, input, clienteFifo)
      })
    }
    return this.txManager.executeWithLock('PEDIDO', input.pedidoId, (tx) => this.entregarBajoCandado(tx, input, null))
  }

  private async entregarBajoCandado(tx: TransactionClient, input: EntregarPedidoInput, clienteFifo: string | null): Promise<EntregarPedidoResult> {
    {
      const pedido = await this.pedidoRepo.findById(PedidoId.from(input.pedidoId), tx)
      if (!pedido) throw new Error('PEDIDO_NOT_FOUND')
      const tieneRegalos = pedido.items.some(i => i.cantRegaloPedido > 0)
      if (tieneRegalos && !input.offlineId) throw new RegaloPedidoError('REGALO_CLAVE_REQUERIDA')

      const huellaEntrega = createHash('sha256').update(JSON.stringify({
        items: [...input.itemsEntregados].sort((a, b) => a.producto.localeCompare(b.producto)),
        pagos: input.pagos ?? [], oficina: input.oficina ? {
          ...input.oficina,
          fechaEntrega: input.oficina.fechaEntregaGenerada ? null : input.oficina.fechaEntrega,
        } : null,
        fecha: input.entregadoAt ?? null, embarqueId: input.embarqueId ?? null,
        embarqueEntregaId: input.embarqueEntregaId ?? null, clienteRetiro: input.clienteRetiro ?? false,
      })).digest('hex')
      if (input.offlineId && (exigiblesActivos() || tieneRegalos)) {
        const anterior = await tx.entregaExigible.findUnique({
          where: { pedidoId_eventoId: { pedidoId: input.pedidoId, eventoId: input.offlineId } },
          select: { huella: true },
        })
        if (anterior) {
          if (anterior.huella !== huellaEntrega) throw new Error('ENTREGA_IDEMPOTENCIA_CONFLICTO')
          return { pedido: PedidoDTOMapper.toResumen(pedido), deduped: true }
        }
      }

      // FASE 1 (ADR-IDEMPOTENCIA-001): dedup por clave idempotente persistida.
      // Un replay con el mismo offlineId retorna deduped:true aunque el estado
      // ya no sea ENTREGADO (más robusto que el dedup por estado, que depende
      // de que el estado no se haya revertido por un camino intermedio).
      if (input.offlineId && pedido.entregaOfflineId === input.offlineId) {
        return {
          pedido: PedidoDTOMapper.toResumen(pedido),
          deduped: true,
        }
      }

      // PR-1B (Adenda v1.2 §3.2 punto 4): contexto físico de la entrega. Se
      // resuelve y se deduplica ANTES de modificar Pedido/Pago. `entregaOfflineId`
      // guarda una sola clave reciente y no cubre el replay viejo tras varios
      // parciales; la clave por línea del evento (`entrega:<id>:<PRODUCTO>`, única
      // en `EmbarqueMovimiento.offlineId`) sí.
      const eventoFisico = await this.resolverEventoFisico(tx, input)
      const misionRegalo = tieneRegalos && input.embarqueEntregaId
        ? await tx.embarque.findUnique({ where: { id: input.embarqueEntregaId }, select: { id: true, estado: true, trabajadorId: true } }) : null
      if (tieneRegalos && input.embarqueEntregaId && (!misionRegalo || misionRegalo.estado === 'CANCELADO')) {
        throw new Error('EMBARQUE_ENTREGA_INVALIDO')
      }
      if (eventoFisico) {
        const previo = await tx.embarqueMovimiento.findFirst({
          where: { offlineId: { startsWith: claveEventoEntrega(eventoFisico.eventoEntregaId, '') } },
          select: { id: true },
        })
        if (previo) {
          return {
            pedido: PedidoDTOMapper.toResumen(pedido),
            deduped: true,
          }
        }
      }

      // F-N7: dedup check DENTRO del lock. Si el pedido ya está
      // ENTREGADO, devolvemos el estado actual sin hacer trabajo.
      if (pedido.estadoEntrega.get() === 'ENTREGADO') {
        return {
          pedido: PedidoDTOMapper.toResumen(pedido),
          deduped: true,
          // Otro envío ya entregó este pedido (el mismo offlineId se atendió arriba):
          // si este traía cobro, no se registra — se avisa en vez de perderlo.
          ...(tieneCobro(input) ? { pagosNoAplicados: true } : {}),
        }
      }

      // TEMPORAL-SIN-EMBARQUE(#472): la entrega de oficina es la única vía que
      // admite PENDIENTE|NO_ENTREGADO → ENTREGADO (la tabla global no cambia).
      const oficina = input.oficina
      if (!(oficina ? pedido.puedeEntregarOficina() : pedido.puedeEntregar())) {
        throw new Error('TRANSICION_INVALIDA')
      }
      const repartidorOficinaId = oficina
        ? await this.validarEntregaOficina(tx, pedido, oficina, tieneCobro(input))
        : undefined
      // Embarque del que sale el pedido al registrarlo desde la oficina (se lee
      // ANTES de entregar: una entrega parcial ya lo suelta sola).
      const embarqueAntesOficina = oficina ? pedido.embarqueId : undefined

      // Register delivery quantities + metadata (photo, GPS, visit code).
      // PR-1: `entregar()` acumula. La cantidad se CLAMPEA al resto pendiente de
      // la línea — así un replay offline con un delta calculado sobre un
      // `cantEntrega` viejo (p.ej. una entrega encolada antes de un cierre
      // parcial) nunca sobrepasa `cantPedido` ni queda atascado en la cola.
      const entregasClampeadas = input.itemsEntregados.map(ie => {
        const item = pedido.items.find(i => i.producto === ie.producto)
        if (item?.cantRegaloPedido && ie.cantidadRegalo === undefined) {
          throw new RegaloPedidoError('REGALO_DESGLOSE_REQUERIDO')
        }
        const cantidadRegalo = ie.cantidadRegalo ?? 0
        if (!Number.isSafeInteger(cantidadRegalo) || cantidadRegalo < 0 || cantidadRegalo > 2_147_483_647 ||
            (cantidadRegalo > 0 && !item?.cantRegaloPedido)) {
          throw new RegaloPedidoError('REGALO_CANTIDAD_INVALIDA')
        }
        const resto = item ? item.cantPedido - item.cantEntrega : ie.cantidad
        return {
          producto: ie.producto,
          cantPedido: item?.cantPedido ?? 0,
          cantEntregaActual: item?.cantEntrega ?? 0,
          cantidadAEntregar: Math.max(0, Math.min(ie.cantidad, resto)),
          cantidadRegaloAEntregar: Math.min(cantidadRegalo, item?.faltanteRegalo ?? 0),
          regalo: item?.regalo,
        }
      })

      // Reconexión N2 (I-11, AGUA_BAMBU_N2_ALS_v2.0.md §3.4bis): la porción
      // de esta entrega que cae en zona reservada por una ObligacionPendiente
      // ABIERTA se aplica a su cumplimiento (acotada a su pendiente real) en
      // vez de rechazarse — el Pedido sigue siendo la única autoridad de
      // cuánto se entregó (sin cambios abajo); esto solo espeja la porción
      // correspondiente en la obligación gestionada.
      await aplicarEntregaConObligacion(tx, input.pedidoId, entregasClampeadas, input.actorId)

      // #447 (QA ronda 4): una entrega parcial en la calle suelta el pedido del embarque; el cierre lo necesita.
      const embarqueAntesDeEntregar = pedido.embarqueId
      pedido.entregar(
        entregasClampeadas.map(e => ({ producto: e.producto, cantidad: e.cantidadAEntregar, cantidadRegalo: e.cantidadRegaloAEntregar })),
        {
          fotoEntrega: input.fotoEntrega,
          gpsLat: input.gpsLat,
          gpsLng: input.gpsLng,
          gpsAccuracy: input.gpsAccuracy,
          gpsJustificacion: input.gpsJustificacion,
          entregadoConGps: oficina ? false : input.entregadoConGps,
          entregadoAt: oficina ? oficina.fechaEntrega : (input.entregadoAt ? new Date(input.entregadoAt) : undefined),
          codigoVisita: input.codigoVisita,
          entregaOfflineId: input.offlineId,
          desdeOficina: Boolean(oficina),
        },
      )
      if (oficina) {
        pedido.registrarEntregaOficina({
          repartidorId: repartidorOficinaId,
          nota: oficina.nota?.trim() || 'Entrega registrada por la oficina sin embarque',
          adminId: input.actorId ?? '',
        })
      }

      // Retiro del cliente: sale del embarque en la misma transacción (si fue una
      // entrega parcial, `entregar()` ya lo soltó). Sin evento físico del vehículo.
      const embarqueLiberadoId = input.clienteRetiro ? pedido.embarqueId : embarqueAntesOficina
      if (input.clienteRetiro || oficina) pedido.liberarEmbarque()

      // #1203: con otras deudas, el cobro de la oficina paga primero las más antiguas (mismo reparto que «Cobrar
      // fiado») y a este pedido solo llega su parte, nunca más que su saldo; lo que sobra queda como saldo a favor.
      // Sin otras deudas `aplicarCobroEntregaFifo` no escribe nada y devuelve null: el camino de siempre.
      let pagosPedido = input.pagos ?? []
      // #1224: en ruta, quien recibió el dinero es el trabajador del embarque de captura (nunca un dato del cliente).
      const extrasRuta = esCobroRuta(input) && pagosPedido.length > 0
        ? { recibidoPorId: await this.trabajadorDelEmbarque(tx, input.embarqueId as string), ocurridoAt: null }
        : undefined
      const extrasPago = oficina
        ? {
            recibidoPorId: oficina.recibioDinero === 'REPARTIDOR' ? (repartidorOficinaId ?? null) : null,
            // La fecha del hecho solo se guarda si difiere del registro (#402).
            ocurridoAt: diaBogota(oficina.fechaEntrega) !== todayStringBogota() ? oficina.fechaEntrega : null,
          }
        : extrasRuta
      // Saldo de este pedido con la entrega aplicada y antes del cobro: si el repartidor recibe al menos esto, la deuda
      // total del cliente no crece aunque el dinero pague primero fiados más antiguos (#1224, regla antifraude #318).
      const saldoAntesDelCobroCentavos = pedido.saldo.cents
      let cobroFifo: CobroEntregaFifoResultado | null = null
      if (clienteFifo && pedido.clienteId === clienteFifo && pagosPedido.length > 0) {
        cobroFifo = await aplicarCobroEntregaFifo(tx, {
          clienteId: clienteFifo,
          pedidoId: input.pedidoId,
          pedidoNumero: pedido.numero,
          saldoPedidoCentavos: saldoAntesDelCobroCentavos,
          pagos: pagosPedido,
          offlineId: input.offlineId ?? null,
          extrasPago: oficina ? (extrasPago as { recibidoPorId: string | null; ocurridoAt: Date | null })
            : { recibidoPorId: extrasRuta?.recibidoPorId ?? null, ocurridoAt: null, embarqueId: input.embarqueId ?? null },
          origen: oficina ? 'ENTREGA_OFICINA' : 'ENTREGA_RUTA',
          usuarioId: input.actorId,
        })
        if (cobroFifo) pagosPedido = cobroFifo.pagosPedido as typeof pagosPedido
      }

      // Register payments
      if (pagosPedido.length > 0) {
        for (const p of pagosPedido) {
          pedido.registrarPago(p)
        }
        // ADR-PAGO-REPORTADO-CONFIRMADO-001 §2: una lectura de Config por
        // entrega (helper vía tx — `getConfig`/`unstable_cache` no funciona
        // fuera de un request context, rompe los unit tests del use case).
        const metodosConfirmacion = await leerMetodosRequierenConfirmacion(
          tx as unknown as Parameters<typeof leerMetodosRequierenConfirmacion>[0],
        )
        // ADR-PAGO-EMBARQUE-CAPTURA-001: el cobro de la entrega se capturó en el
        // embarque que declara el payload (validado en el route). Nunca se
        // deriva de `pedido.embarqueId`.
        // #1222 fase 2: la base registra en cada Pago quién hizo la entrega (usuario de la sesión).
        await fijarUsuarioDeCambio(tx, input.actorId)
        await this.pagoRepo.createMany(
          pedido.id.get(),
          pagosPedido,
          tx,
          metodosConfirmacion,
          input.embarqueId ?? null,
          extrasPago,
        )
      }

      // TEMPORAL-SIN-EMBARQUE(#472): reglas de deuda de la oficina, con el saldo
      // ya resultante y ANTES de persistir (si falla, el rollback deja todo igual).
      if (oficina) this.validarDeudaOficina(pedido, oficina)

      // Antifraude (#318): quien reparte no crea crédito por su cuenta. Se evalúa con
      // el saldo ya resultante y ANTES de persistir: si falla, el rollback deja el
      // pedido sin entregar y sin cobro. Aplica a toda porción entregada sin pagar y a
      // deudores reales (la venta anónima no puede dejar saldo en absoluto).
      // #1224: con reparto en ruta, si lo recibido cubre el saldo de este pedido la deuda total no crece (el dinero pagó
      // fiados más antiguos) y la entrega se acepta aunque este pedido quede con el saldo heredado.
      const deudaTotalNoCrece = cobroFifo !== null && cobroFifo.montoRecibidoCentavos >= saldoAntesDelCobroCentavos
      if (
        input.exigirDeudaAceptada &&
        !deudaTotalNoCrece &&
        !input.clienteRetiro &&
        (exigiblesActivos() ? pedido.items.reduce((t, i) => t + i.subtotalEntregado.cents, 0) > pedido.totalPagado.cents : pedido.estadoEntrega.get() === 'ENTREGADO') &&
        pedido.saldo.cents > 0
      ) {
        const fila = await tx.pedido.findUnique({
          where: { id: input.pedidoId },
          select: { promesaPagoFecha: true },
        })
        if (pedido.clienteId === CANONICAL_CONSUMIDOR_FINAL_ID || !fila?.promesaPagoFecha) {
          throw new Error('FIADO_NO_AUTORIZADO')
        }
      }

      // #473: regla de dominio única — un cliente sin nombre (CONSUMIDOR_FINAL) nunca queda
      // ENTREGADO con saldo, entregue quien entregue (oficina, repartidor) y por el camino que
      // sea (entrega normal, retiro del cliente, última entrega parcial): sin nombre no hay a
      // quién cobrarle después (V4). Va DESPUÉS de los candados de arriba para conservar sus
      // mensajes y ANTES de persistir: si falla, el rollback deja todo igual.
      if (
        pedido.clienteId === CANONICAL_CONSUMIDOR_FINAL_ID &&
        (exigiblesActivos() ? pedido.items.reduce((t, i) => t + i.subtotalEntregado.cents, 0) > pedido.totalPagado.cents : pedido.estadoEntrega.get() === 'ENTREGADO') &&
        pedido.saldo.cents > 0
      ) {
        throw new Error('DEUDOR_REQUERIDO')
      }

      // Persist pedido
      const updated = await this.pedidoRepo.update(pedido, tx)
      // #447 (QA ronda 4, R4.2): salió del vehículo y del embarque a la vez. Queda lo que llevaba al soltarse, para que
      // el cierre de ese embarque cuente estas unidades y la próxima misión no las cuente como suyas.
      if (embarqueAntesDeEntregar && !pedido.embarqueId && !oficina && !input.clienteRetiro) {
        const fila = await tx.pedido.findUnique({ where: { id: input.pedidoId }, select: Object.fromEntries(CAMPOS_ENTREGA.map((c) => [c, true])) as Record<(typeof CAMPOS_ENTREGA)[number], true> })
        if (fila) await registrarAcumuladoAlSalir(tx, { id: input.pedidoId, numero: updated.numero }, embarqueAntesDeEntregar, fila, input.actorId ?? null)
      }

      // #656: cada entrega registra su valor exigible en la MISMA transacción. Precio tomado del item del pedido.
      await registrarEntregaExigible(tx, {
        pedidoId: input.pedidoId,
        conservarEvento: tieneRegalos,
        eventoId: input.offlineId, huella: huellaEntrega,
        entregadoAt: oficina ? oficina.fechaEntrega : (input.entregadoAt ? new Date(input.entregadoAt) : new Date()),
        lineas: entregasClampeadas.map(e => ({
          producto: e.producto,
          cantidad: e.cantidadAEntregar,
          precioCents: pedido.items.find(i => i.producto === e.producto)?.precio.total(1).cents ?? 0,
          precioUnitario: pedido.items.find(i => i.producto === e.producto)?.precio.toDecimal(),
          cantidadPrevia: e.cantEntregaActual,
        })),
        pedido: {
          total: updated.total.cents / 100,
          totalPagado: updated.totalPagado.cents / 100,
          saldo: updated.saldo.cents / 100,
        },
      })

      // Fiado de la oficina: la promesa de pago queda en el pedido (misma
      // columna que usa el antifraude #318 y el cron de vencimientos).
      if (oficina?.promesaPagoFecha && updated.items.reduce((t, i) => t + i.subtotalEntregado.cents, 0) > updated.totalPagado.cents && updated.saldo.cents > 0) {
        await tx.pedido.update({ where: { id: input.pedidoId }, data: { promesaPagoFecha: oficina.promesaPagoFecha } })
      }

      // PR-1B: evento físico en la MISMA transacción que `cantEntrega`, con la
      // cantidad realmente aplicada tras el clamp (nunca la pedida; nunca 0).
      if (eventoFisico) {
        await this.registrarEventoFisico(tx, eventoFisico, input.pedidoId, entregasClampeadas)
      } else if (input.embarqueEntregaId && input.offlineId && entregasClampeadas.some(e => e.regalo)) {
        // Una misión anterior no se convierte al modo vivo por recibir un
        // regalo. Su parte comercial se concilia al cerrar; la gratuita sale
        // una vez como PROMOCION y conserva el vínculo explícito del hecho.
        await this.registrarEventoFisico(tx, { embarqueId: input.embarqueEntregaId, eventoEntregaId: input.offlineId,
          posCierre: misionRegalo?.estado === 'CERRADO', legado: true }, input.pedidoId, entregasClampeadas)
      }

      // FASE FINAL (ADR-MONETARIO-001, §12): proyección de auditoría de los pagos.
      if (pagosPedido.length > 0) {
        const montoPagadoEnEntrega = pagosPedido.reduce((sum, p) => sum + p.monto, 0)
        await registrarReceivableEntry(tx, {
          pedidoId: updated.id.get(),
          clienteId: updated.clienteId,
          tipo: 'PAGO',
          monto: montoPagadoEnEntrega,
          saldoResultante: updated.saldo.toDecimal(),
          totalPagadoResultante: updated.totalPagado.toDecimal(),
        })
      }

      // #660: toda captura de dinero actualiza la proyección de factura,
      // incluida una entrega parcial. La entrega física sin cobro conserva
      // la obligación y una parcial nunca fija otra fecha de factura.
      const entregaCompleta = updated.estadoEntrega.get() === 'ENTREGADO'
      const factura = await this.facturaRepo.findByPedidoId(pedido.id.get(), tx)
      // Un cobro SIEMPRE mueve el saldo del pedido, así que la factura debe
      // seguirlo aunque la entrega sea parcial (V3: mismo saldo que el pedido).
      if (factura && (entregaCompleta || tieneCobro(input))) {
        await this.facturaRepo.update({
          ...factura,
          total: updated.total.toDecimal(),
          saldo: updated.saldo.toDecimal(),
          estado: updated.saldo.toDecimal() <= 0
            ? 'PAGADA'
            : (updated.totalPagado.toDecimal() > 0 ? 'PARCIAL' : 'EMITIDA'),
          montoPagado: updated.totalPagado.toDecimal(),
        }, tx)
      }

      // PR-1: NO se crea pedido hijo para el faltante. La cantidad pendiente
      // vive en el propio pedido (`cantEntrega < cantPedido`, estado PENDIENTE)
      // y se cumple con una entrega posterior. `crearPedidoHijo()` queda como
      // legacy hasta la migración (ADR PR-1 §8).

      await logAudit({
        entidad: 'Pedido',
        registroId: updated.id.get(),
        accion: 'UPDATE',
        datos: {
          accion: oficina ? 'ENTREGA_OFICINA' : 'ENTREGA',
          estadoEntrega: updated.estadoEntrega.get(),
          estadoPago: updated.estadoPago.get(),
          parcial: !entregaCompleta,
          // #516: evidencia por entrega, nunca reconstruir del acumulado.
          // Se guarda con la operación y su deduplicación existentes.
          consultaEntrega: {
            version: 1,
            precisionFecha: oficina ? oficina.precisionFecha ?? 'DIA' : 'INSTANTE',
            fecha: (oficina?.fechaEntrega ?? (input.entregadoAt ? new Date(input.entregadoAt) : new Date())).toISOString(),
            repartidorId: oficina ? repartidorOficinaId ?? null : eventoFisico
              ? (await tx.embarque.findUnique({ where: { id: eventoFisico.embarqueId }, select: { trabajadorId: true } }))?.trabajadorId ?? null : null,
            ...(tieneRegalos ? {
              regalosPedido: true,
              ...(misionRegalo ? { embarqueId: misionRegalo.id,
                repartidorId: misionRegalo.trabajadorId,
                ...(misionRegalo.estado === 'CERRADO' ? { posCierre: true } : {}),
              } : {}),
            } : {}),
            // #630/#452: origen físico de ESTA entrega, no la asignación
            // que tenga el pedido cuando se consulte. null = retiro directo;
            // ausencia = oficina sin evidencia suficiente de custodia.
            ...(input.clienteRetiro ? { embarqueSalidaId: null } : oficina ? {} : {
              embarqueSalidaId: eventoFisico?.embarqueId ?? misionRegalo?.id ?? embarqueAntesDeEntregar ?? null,
            }),
            eventoEntregaId: eventoFisico?.eventoEntregaId ?? null,
            cantidades: entregasClampeadas.map(e => ({ producto: e.producto,
              cantidad: e.cantidadAEntregar + e.cantidadRegaloAEntregar,
              ...(e.regalo ? { cantidadConPrecio: e.cantidadAEntregar, cantidadRegalo: e.cantidadRegaloAEntregar } : {}),
            })),
          },
          ...(oficina
            ? {
                repartidorId: repartidorOficinaId ?? null,
                recibioDinero: tieneCobro(input) ? oficina.recibioDinero : null,
                fechaEntrega: oficina.fechaEntrega.toISOString(),
                nota: oficina.nota ?? null,
                saleDeEmbarqueId: embarqueAntesOficina ?? null,
              }
            : {}),
        },
        usuarioId: input.actorId,
      }, tx)

      if (embarqueLiberadoId) {
        await logAudit({
          entidad: 'Embarque',
          registroId: embarqueLiberadoId,
          accion: 'UPDATE',
          datos: { accion: 'ENTREGA_RETIRO_CLIENTE', pedidoId: updated.id.get(), pedidoNumero: updated.numero },
          usuarioId: input.actorId,
        }, tx)
      }

      return {
        pedido: PedidoDTOMapper.toResumen(updated),
        hijo: undefined,
        ...(embarqueLiberadoId ? { embarqueLiberadoId } : {}),
        ...(cobroFifo ? { cobroOtrasDeudas: { pagosAplicados: cobroFifo.pagosOtros.map(({ pedidoId, numero, montoAplicado, saldoRestante }) => ({ pedidoId, numero, montoAplicado, saldoRestante })),
          culminados: cobroFifo.culminados, saldoFavorAcreditado: cobroFifo.saldoFavorAcreditado } } : {}),
      }
    }
  }

  /**
   * TEMPORAL-SIN-EMBARQUE(#472): reglas previas de la entrega de oficina. Todo se
   * decide dentro del lock del pedido, con datos frescos. Devuelve el repartidor
   * responsable (nuevo o el ya fijado en el pedido).
   */
  /** #1224: trabajador del embarque de captura = quien recibió el dinero en ruta. `null` si el embarque no tiene. */
  private async trabajadorDelEmbarque(tx: TransactionClient, embarqueId: string): Promise<string | null> {
    const embarque = await tx.embarque.findUnique({ where: { id: embarqueId }, select: { trabajadorId: true } })
    return embarque?.trabajadorId ?? null
  }

  private async validarEntregaOficina(
    tx: TransactionClient,
    pedido: Pedido,
    oficina: EntregaOficinaInput,
    hayCobro: boolean,
  ): Promise<string | undefined> {
    await validarFechaHechoOficina(tx, oficina.fechaEntrega, 'entrega')

    const esDomicilio = pedido.canal.get() === 'DOMICILIO'
    const fijado = pedido.entregadoPorId
    let repartidorId = oficina.repartidorId
    if (fijado) {
      if (repartidorId && repartidorId !== fijado) {
        throw new EntregaOficinaError(
          'REPARTIDOR_DISTINTO',
          'Este pedido ya tiene un repartidor responsable. Un pedido tiene un solo repartidor.',
        )
      }
      repartidorId = fijado
    } else if (repartidorId) {
      const t = await tx.trabajador.findUnique({
        where: { id: repartidorId },
        select: { activo: true, usaMoto: true },
      })
      if (!t || !t.activo || !t.usaMoto) {
        throw new EntregaOficinaError(
          'REPARTIDOR_INVALIDO',
          'Ese trabajador no aparece en la lista: solo se pueden elegir trabajadores activos con moto.',
        )
      }
    } else if (esDomicilio) {
      throw new EntregaOficinaError('REPARTIDOR_REQUERIDO', 'Elige quién entregó el pedido.')
    }

    if (repartidorId && esDomicilio) {
      const nomina = await nominaQueCubre(tx, repartidorId, oficina.fechaEntrega)
      if (nomina) {
        throw new EntregaOficinaError(
          'NOMINA_EXISTENTE',
          'La nómina de ese repartidor para esa fecha ya está hecha y su comisión se perdería. Elige una fecha de un período abierto o habla con quien liquida la nómina.',
        )
      }
    }

    if (hayCobro) {
      if (!oficina.recibioDinero) {
        throw new EntregaOficinaError('QUIEN_RECIBIO_REQUERIDO', 'Indica quién recibió el dinero.')
      }
      if (oficina.recibioDinero === 'REPARTIDOR' && !repartidorId) {
        throw new EntregaOficinaError('QUIEN_RECIBIO_REQUERIDO', 'Para decir que lo recibió el repartidor, elige primero quién fue.')
      }
    }
    return repartidorId
  }

  /** Deuda de la oficina: nunca a un cliente anónimo; el fiado exige promesa de pago futura. */
  private validarDeudaOficina(pedido: Pedido, oficina: EntregaOficinaInput): void {
    const saldo = pedido.saldo.cents
    if (saldo <= 0) return
    if (pedido.clienteId === CANONICAL_CONSUMIDOR_FINAL_ID) {
      throw new EntregaOficinaError(
        'DEUDOR_REQUERIDO',
        'No se puede dejar fiado a un cliente sin nombre. Registra el pago completo o elige un cliente real.',
      )
    }
    if (exigiblesActivos() ? pedido.items.reduce((t, i) => t + i.subtotalEntregado.cents, 0) <= pedido.totalPagado.cents : pedido.estadoEntrega.get() !== 'ENTREGADO') return
    if (!oficina.promesaPagoFecha) {
      throw new EntregaOficinaError('PROMESA_REQUERIDA', 'Si queda debiendo, necesitamos hasta cuándo promete pagar.')
    }
    if (diaBogota(oficina.promesaPagoFecha) < todayStringBogota()) {
      throw new EntregaOficinaError('PROMESA_PASADA', 'La fecha de promesa de pago no puede estar en el pasado.')
    }
  }

  /**
   * PR-1B: ¿esta entrega genera evento físico? Solo si el payload declara el
   * contexto físico (`embarqueEntregaId`) Y ese embarque usa el modo de entrega
   * viva (flag por fecha de creación, o ya tiene eventos atribuidos). Sin
   * contexto físico = punto/oficina sin custodia de vehículo → sin evento.
   */
  private async resolverEventoFisico(
    tx: TransactionClient,
    input: EntregarPedidoInput,
  ): Promise<{ embarqueId: string; eventoEntregaId: string; posCierre: boolean } | null> {
    if (!input.embarqueEntregaId || !input.offlineId) return null
    const embarque = await tx.embarque.findUnique({
      where: { id: input.embarqueEntregaId },
      select: { id: true, estado: true, createdAt: true },
    })
    if (!embarque || embarque.estado === 'CANCELADO') return null
    const activo =
      embarqueUsaEntregaVivaPorFlag(embarque.createdAt) ||
      (await tx.embarqueMovimiento.count({
        where: { embarqueId: embarque.id, tipo: { in: ['ENTREGA', 'PROMOCION'] }, metadata: { path: ['captura'], equals: CAPTURA_ENTREGA_PEDIDO } },
      })) > 0
    if (!activo) return null
    return { embarqueId: embarque.id, eventoEntregaId: input.offlineId, posCierre: embarque.estado === 'CERRADO' }
  }

  private async registrarEventoFisico(
    tx: TransactionClient,
    evento: { embarqueId: string; eventoEntregaId: string; posCierre: boolean; legado?: boolean },
    pedidoId: string,
    lineas: Array<{ producto: string; cantidadAEntregar: number; cantidadRegaloAEntregar: number; regalo?: RegaloPedidoItem }>,
  ): Promise<void> {
    for (const l of lineas) {
      if (l.cantidadAEntregar > 0 && !evento.legado) await tx.embarqueMovimiento.create({
        data: {
          embarqueId: evento.embarqueId,
          tipo: 'ENTREGA',
          producto: l.producto,
          cantidad: l.cantidadAEntregar,
          origen: 'VEHICULO',
          destino: 'CLIENTE',
          offlineId: claveEventoEntrega(evento.eventoEntregaId, l.producto),
          metadata: {
            captura: CAPTURA_ENTREGA_PEDIDO,
            pedidoId,
            eventoEntregaId: evento.eventoEntregaId,
            ...(evento.posCierre ? { posCierre: true } : {}),
          },
        },
      })
      // ADR-PROMOCION-001: lo gratuito sale como PROMOCION, nunca además como
      // ENTREGA. Ambas partes comparten identidad y auditoría del mismo hecho.
      if (l.cantidadRegaloAEntregar > 0 && l.regalo) await tx.embarqueMovimiento.create({
        data: {
          embarqueId: evento.embarqueId, tipo: 'PROMOCION', producto: l.producto,
          cantidad: l.cantidadRegaloAEntregar, origen: 'VEHICULO', destino: 'CLIENTE',
          offlineId: claveEventoEntrega(evento.eventoEntregaId, `REGALO:${l.producto}`),
          userId: l.regalo.autorizadoPorId,
          authorization: l.regalo.motivo,
          metadata: { captura: evento.legado ? CAPTURA_REGALO_LEGADO : CAPTURA_ENTREGA_PEDIDO, pedidoId, eventoEntregaId: evento.eventoEntregaId,
            regaloPedido: true, autorizadoEn: l.regalo.autorizadoEn.toISOString(),
            ...(evento.posCierre ? { posCierre: true } : {}),
          },
        },
      })
    }
    if (evento.posCierre) {
      // Adenda §3.2 punto 5: un evento genuino que llega con el embarque ya
      // cerrado no se reatribuye ni se bloquea; queda auditado para revisión.
      await logAudit({
        entidad: 'Embarque',
        registroId: evento.embarqueId,
        accion: 'UPDATE',
        datos: { accion: 'ENTREGA_POST_CIERRE', pedidoId, eventoEntregaId: evento.eventoEntregaId },
      }, tx)
    }
  }
}
