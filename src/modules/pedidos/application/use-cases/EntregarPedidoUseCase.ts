import { exigirEntregaProductoReservada, leerReservaParcial } from '@/modules/embarques/domain/services/reserva-parcial.service'
import { consumirBonoDeSaldoFavor, montoBonoDePagos } from '@/lib/bono-saldo-favor'
import { trabajadorAptoReparto } from '@/lib/trabajador-reparto'
import { registrarSolicitudReduccion } from './ReduccionComercialUseCases'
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
import { aplicarCobroEntregaFifo, listarPedidosCobro, type CobroEntregaFifoResultado } from '@/lib/cobro-entrega-fifo'
import type { RegaloPedidoItem } from '../../domain/entities/PedidoItem'
import { fijarUsuarioDeCambio } from '@/lib/usuario-transaccion'


const tieneBono = (input: EntregarPedidoInput): boolean => (input.pagos ?? []).some(p => p.metodo === 'BONO' && p.monto > 0)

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
    // cliente se lee antes; si cambió antes de obtener PEDIDO, se rechaza el cobro obsoleto para revisar el reparto.
    const clienteFifo = (cobroRepartible(input) || tieneBono(input))
      ? await this.txManager.execute(async (tx) => (await tx.pedido.findUnique({ where: { id: input.pedidoId }, select: { clienteId: true } }))?.clienteId ?? null)
      : null
    if (clienteFifo && clienteFifo !== CANONICAL_CONSUMIDOR_FINAL_ID) {
      return this.txManager.executeWithLock('CARTERA', clienteFifo, async (tx) => {
        const pedidosBloqueados = new Set([input.pedidoId, ...(cobroRepartible(input) ? await listarPedidosCobro(tx, [clienteFifo]) : [])])
        for (const id of [...pedidosBloqueados].sort()) await acquireAdvisoryLockTx(tx, 'PEDIDO', id)
        return this.entregarBajoCandado(tx, input, clienteFifo, pedidosBloqueados)
      })
    }
    return this.txManager.executeWithLock('PEDIDO', input.pedidoId, (tx) => this.entregarBajoCandado(tx, input, clienteFifo))
  }

  private async entregarBajoCandado(tx: TransactionClient, input: EntregarPedidoInput, clienteFifo: string | null, pedidosBloqueados: ReadonlySet<string> = new Set([input.pedidoId])): Promise<EntregarPedidoResult> {
    {
      let pedido = await this.pedidoRepo.findById(PedidoId.from(input.pedidoId), tx)
      if (!pedido) throw new Error('PEDIDO_NOT_FOUND')
      // #452: la salida física y la disponibilidad de la carga deben verse
      // atómicamente. PEDIDO ya está adquirido; CARGA(s) en orden estable.
      const misiones = [...new Set([pedido.embarqueId, input.embarqueEntregaId, input.actorRepartidor ? input.embarqueId : null].filter((id): id is string => !!id))].sort()
      for (const id of misiones) await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA', id)
      if (misiones.length) {
        pedido = await this.pedidoRepo.findById(PedidoId.from(input.pedidoId), tx)
        if (!pedido) throw new Error('PEDIDO_NOT_FOUND')
      }
      const misionActor = input.actorRepartidor && input.actorId && pedido.embarqueId &&
        (!input.embarqueEntregaId || input.embarqueEntregaId === pedido.embarqueId)
        ? await tx.embarque.findFirst({ where: { id: pedido.embarqueId, trabajador: { userId: input.actorId, activo: true }, estado: { not: 'CANCELADO' } }, select: { id: true, estado: true } })
        : null
      const actorTieneMision = !input.actorRepartidor || Boolean(misionActor)
      const tieneRegalos = pedido.items.some(i => i.cantRegaloPedido > 0)
      if (tieneRegalos && !input.offlineId) throw new RegaloPedidoError('REGALO_CLAVE_REQUERIDA')

      const huellaEntrega = input.huellaComandoRuta ?? createHash('sha256').update(JSON.stringify({
        items: [...input.itemsEntregados].sort((a, b) => a.producto.localeCompare(b.producto)),
        ...(input.reduccionSolicitada ? { reduccionSolicitada: input.reduccionSolicitada } : {}),
        pagos: input.pagos ?? [], oficina: input.oficina ? {
          ...input.oficina,
          fechaEntrega: input.oficina.fechaEntregaGenerada ? null : input.oficina.fechaEntrega,
        } : null,
        fecha: input.entregadoAt ?? null, embarqueId: input.embarqueId ?? null,
        embarqueEntregaId: input.embarqueEntregaId ?? null, clienteRetiro: input.clienteRetiro ?? false,
      })).digest('hex')
      if (input.offlineId && (exigiblesActivos() || tieneRegalos || input.cantidadesEsperadas || input.actorRepartidor)) {
        const anterior = await tx.entregaExigible.findUnique({
          where: { pedidoId_eventoId: { pedidoId: input.pedidoId, eventoId: input.offlineId } },
          select: { huella: true },
        })
        if (anterior) {
          if (!actorTieneMision && !(input.actorId && input.embarqueEntregaId &&
              await tx.embarqueMovimiento.findFirst({ where: {
                embarqueId: input.embarqueEntregaId, embarque: { trabajador: { userId: input.actorId } },
                tipo: { in: ['ENTREGA','PROMOCION'] },
                AND: [
                  { metadata: { path: ['captura'], equals: CAPTURA_ENTREGA_PEDIDO } },
                  { metadata: { path: ['pedidoId'], equals: input.pedidoId } },
                  { metadata: { path: ['eventoEntregaId'], equals: input.offlineId } },
                ],
              }, select: { id: true } }))) throw new Error('ENTREGA_CAMBIO_CONCURRENTE')
          if (anterior.huella !== huellaEntrega) throw new Error('ENTREGA_IDEMPOTENCIA_CONFLICTO')
          return { pedido: PedidoDTOMapper.toResumen(pedido), deduped: true }
        }
      }

      // El handler puede aceptar el replay del repartidor que perdió la
      // asignación tras una parcial. La única salida permitida es la huella
      // exacta de arriba: no depender del flag ni del snapshot del cliente.
      // También revalidamos el dueño actual bajo PEDIDO y CARGA para el
      // cliente legacy que no envía cantidadesEsperadas.
      if (!actorTieneMision) throw new Error('ENTREGA_CAMBIO_CONCURRENTE')

      // Una preparación no autoriza un hecho físico ni una captura de dinero,
      // aunque un pedido legado figure EN_RUTA. Se evalúa tras comprobar el
      // replay exacto: el sync tardío de una misión CERRADA sigue permitido.
      if (input.actorRepartidor) {
        if (misionActor?.estado === 'ABIERTO') throw new Error('EMBARQUE_AUN_NO_DESPACHADO')
        if (input.embarqueId) {
          const captura = await tx.embarque.findUnique({ where: { id: input.embarqueId }, select: {
            estado: true, trabajador: { select: { userId: true, activo: true } },
          } })
          if (!captura || captura.estado === 'CANCELADO' || !captura.trabajador.activo || captura.trabajador.userId !== input.actorId)
            throw new Error('ENTREGA_CAMBIO_CONCURRENTE')
          if (captura.estado === 'ABIERTO') throw new Error('EMBARQUE_AUN_NO_DESPACHADO')
          if (input.embarqueId !== misionActor?.id) throw new Error('ENTREGA_CAMBIO_CONCURRENTE')
        }
      }

      // FASE 1 (ADR-IDEMPOTENCIA-001): dedup por clave idempotente persistida.
      // Un replay con el mismo offlineId retorna deduped:true aunque el estado
      // ya no sea ENTREGADO (más robusto que el dedup por estado, que depende
      // de que el estado no se haya revertido por un camino intermedio).
      if (input.offlineId && pedido.entregaOfflineId === input.offlineId) {
        if (input.actorRepartidor) throw new Error('ENTREGA_IDEMPOTENCIA_SIN_EVIDENCIA')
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
          if (input.actorRepartidor) throw new Error('ENTREGA_IDEMPOTENCIA_SIN_EVIDENCIA')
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

      // Si durante la espera cambió el titular, no hay CARTERA válida para el
      // nuevo cliente. No degradar silenciosamente el FIFO ni tocar Caja.
      // Un replay exacto ya deduplicado arriba sigue devolviendo su resultado.
      if ((clienteFifo || tieneBono(input)) && pedido.clienteId !== clienteFifo)
        throw new Error('COBRO_CAMBIO_CONCURRENTE: Cambió el titular del pedido. Revisa el cobro antes de registrar.')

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
      if (input.cantidadesEsperadas) {
        if ((input.clienteEsperado !== undefined && input.clienteEsperado !== pedido.clienteId) ||
            (input.saldoEsperado !== undefined && Math.round(input.saldoEsperado * 100) !== pedido.saldo.cents))
          throw new Error('ENTREGA_CAMBIO_CONCURRENTE')
        const esperadas = input.cantidadesEsperadas
        const productos = new Set(input.itemsEntregados.map(i => i.producto))
        if (esperadas.length !== pedido.items.length || new Set(esperadas.map(i => i.producto)).size !== esperadas.length ||
            pedido.items.some(i => !esperadas.some(e => e.producto === i.producto && e.cantPedido === i.cantPedido &&
              e.cantEntrega === i.cantEntrega && e.cantRegaloPedido === i.cantRegaloPedido && e.cantRegaloEntrega === i.cantRegaloEntrega &&
              (e.precio === undefined || e.precio === i.precio.toDecimal()))) ||
            productos.size !== input.itemsEntregados.length ||
            !input.itemsEntregados.some(e => e.cantidad + (e.cantidadRegalo ?? 0) > 0) ||
            input.itemsEntregados.some(e => {
              const i = pedido.items.find(x => x.producto === e.producto)
              return !i || e.cantidad < 0 || e.cantidad > i.faltante || (e.cantidadRegalo ?? 0) > i.faltanteRegalo
            })) throw new Error('ENTREGA_CAMBIO_CONCURRENTE')
      }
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

      // #1392: la entrega del vehículo tiene un límite propio, menor que el
      // compromiso comercial. Se valida bajo los mismos candados antes de
      // mutar entregas, obligaciones o pagos. Retiro y oficina son egresos
      // independientes de fábrica y liberan la reserva por el flujo existente.
      if (pedido.embarqueId && !oficina && !input.clienteRetiro) {
        const fila = await tx.pedido.findUnique({ where: { id: input.pedidoId },
          select: { reservaParcialEmbarque: true, items: { select: {
            id: true, producto: true, cantPedido: true, cantEntrega: true, cantRegaloPedido: true, cantRegaloEntrega: true,
          } } } })
        const reserva = leerReservaParcial(fila?.reservaParcialEmbarque)
        if (reserva && fila) exigirEntregaProductoReservada(reserva, pedido.embarqueId, fila.items,
          entregasClampeadas.filter(e => e.cantidadAEntregar > 0 || e.cantidadRegaloAEntregar > 0).map(e =>
            ({ producto: e.producto, cantidad: e.cantidadAEntregar, regalo: e.cantidadRegaloAEntregar })))
      }

      // Reconexión N2 (I-11, AGUA_BAMBU_N2_ALS_v2.0.md §3.4bis): la porción
      // de esta entrega que cae en zona reservada por una ObligacionPendiente
      // ABIERTA se aplica a su cumplimiento (acotada a su pendiente real) en
      // vez de rechazarse — el Pedido sigue siendo la única autoridad de
      // cuánto se entregó (sin cambios abajo); esto solo espeja la porción
      // correspondiente en la obligación gestionada.
      await aplicarEntregaConObligacion(tx, input.pedidoId, entregasClampeadas, input.actorId)

      // #447 (QA ronda 4): una entrega parcial en la calle suelta el pedido del embarque; el cierre lo necesita.
      const embarqueAntesDeEntregar = pedido.embarqueId
      const valorEntregadoAntes = pedido.items.reduce((t, i) => t + i.subtotalEntregado.cents, 0)
      const pagadoAntes = pedido.totalPagado.cents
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
      if (cobroRepartible(input) && clienteFifo && clienteFifo !== CANONICAL_CONSUMIDOR_FINAL_ID && pagosPedido.length > 0) {
        cobroFifo = await aplicarCobroEntregaFifo(tx, {
          clienteId: clienteFifo,
          pedidosBloqueados,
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
        const montoBono = montoBonoDePagos(pagosPedido)
        // BONO no es dinero nuevo: debitamos saldo real de este cliente, sin FIFO,
        // bajo CARTERA→PEDIDO y después de deduplicar la entrega.
        if (montoBono > 0) await consumirBonoDeSaldoFavor(tx, pedido.clienteId, montoBono)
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
          montoBono > 0 ? { ...extrasPago, bonoConsumido: { clienteId: pedido.clienteId, usuarioId: input.actorId } } : extrasPago,
        )
      }

      // TEMPORAL-SIN-EMBARQUE(#472): reglas de deuda de la oficina, con el saldo
      // ya resultante y ANTES de persistir (si falla, el rollback deja todo igual).
      if (oficina) this.validarDeudaOficina(pedido, oficina)

      // Antifraude (#318): quien reparte no crea crédito por su cuenta. Se evalúa con
      // el saldo ya resultante y ANTES de persistir: si falla, el rollback deja el
      // pedido sin entregar y sin cobro. Aplica a toda porción entregada sin pagar y a
      // deudores reales (la venta anónima no puede dejar saldo en absoluto).
      // #429/#1224: saldo contractual incluye mercancía aún no entregada.
      // Bajo exigibles, el nuevo crédito creado por ESTA entrega es la
      // diferencia de deuda entregada antes/después, descontando el anticipo.
      // El dinero puede pagar fiado anterior sin aumentar la deuda exigible.
      // El cupo de aplicación FIFO sigue siendo el saldo contractual; esta
      // cifra solo decide si la entrega necesita autorización adicional.
      const valorEntregadoDespues = pedido.items.reduce((t, i) => t + i.subtotalEntregado.cents, 0)
      const nuevoExigible = Math.max(0, Math.max(0, valorEntregadoDespues - pagadoAntes) - Math.max(0, valorEntregadoAntes - pagadoAntes))
      const umbralSinNuevaDeuda = exigiblesActivos() ? nuevoExigible : saldoAntesDelCobroCentavos
      const deudaTotalNoCrece = cobroFifo !== null && cobroFifo.montoRecibidoCentavos >= umbralSinNuevaDeuda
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
      // #429/#451: observar no es autorizar. La solicitud queda PENDIENTE, en la
      // misma transacción que la entrega, sin reducción, NC ni saldo favor hasta autorización.
      if (input.reduccionSolicitada) {
        const actor = input.actorId && await tx.user.findUnique({ where: { id: input.actorId }, select: { rol: true, activo: true } })
        if (!actor || actor.rol !== 'REPARTIDOR' || !actor.activo || !input.embarqueEntregaId || !input.offlineId ||
            embarqueAntesDeEntregar !== input.embarqueEntregaId || !input.cantidadesEsperadas || !input.actorId)
          throw new Error('REDUCCION_RUTA:FORBIDDEN: la solicitud requiere la entrega de su embarque.')
        const pendientes = updated.items.filter(i => i.faltante > 0)
        if (!pendientes.length) throw new Error('REDUCCION_RUTA:CANTIDAD_INVALIDA: no quedan cantidades por reducir.')
        for (const i of pendientes) {
          try {
            await registrarSolicitudReduccion(tx, {
              pedidoId: input.pedidoId, producto: i.producto, cantidadReducida: i.faltante,
              motivo: input.reduccionSolicitada.motivo, aceptadoPor: input.reduccionSolicitada.aceptadoPor,
              medio: 'PRESENCIAL', actorId: input.actorId, offlineId: `${input.offlineId}:reduccion:${i.producto}`,
            })
          } catch (error) {
            throw new Error('REDUCCION_RUTA:' + (error instanceof Error ? error.message : 'ERROR'))
          }
        }
      }
      // #447 (QA ronda 4, R4.2): salió del vehículo y del embarque a la vez. Queda lo que llevaba al soltarse, para que
      // el cierre de ese embarque cuente estas unidades y la próxima misión no las cuente como suyas.
      if (embarqueAntesDeEntregar && !pedido.embarqueId && !oficina && !input.clienteRetiro) {
        const fila = await tx.pedido.findUnique({ where: { id: input.pedidoId }, select: Object.fromEntries(CAMPOS_ENTREGA.map((c) => [c, true])) as Record<(typeof CAMPOS_ENTREGA)[number], true> })
        if (fila) await registrarAcumuladoAlSalir(tx, { id: input.pedidoId, numero: updated.numero }, embarqueAntesDeEntregar, fila, input.actorId ?? null)
      }

      // #656: cada entrega registra su valor exigible en la MISMA transacción. Precio tomado del item del pedido.
      await registrarEntregaExigible(tx, {
        pedidoId: input.pedidoId,
        conservarEvento: tieneRegalos || Boolean(input.cantidadesEsperadas) || Boolean(input.actorRepartidor),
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
        select: { activo: true, usaMoto: true, capacidadKg: true },
      })
      if (!trabajadorAptoReparto(t)) {
        throw new EntregaOficinaError(
          'REPARTIDOR_INVALIDO',
          'Ese trabajador no aparece en la lista: solo se pueden elegir trabajadores activos con moto y capacidad válida.',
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
