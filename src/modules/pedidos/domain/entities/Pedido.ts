/**
 * Pedido Entity.
 *
 * Core aggregate root of the pedidos bounded context.
 * Encapsulates all business rules for order lifecycle.
 */

import { Money, calcularSaldo, importeLineaCentavos } from '@/shared/domain'
import type { ProductCode } from '@/shared/domain'
import { PedidoId } from '../value-objects/PedidoId'
import { CanalVO } from '../value-objects/Canal'
import { OrigenPedidoVO } from '../value-objects/OrigenPedido'
import { EstadoEntregaVO } from '../value-objects/EstadoEntrega'
import { EstadoPagoVO } from '../value-objects/EstadoPago'
import { PedidoItem } from './PedidoItem'
import type { PagoData, PedidoHijoData } from '../types'

export interface PedidoProps {
  id: PedidoId
  numero: number
  clienteId: string
  negocioId?: string
  embarqueId?: string
  canal: CanalVO
  origen: OrigenPedidoVO
  estadoEntrega: EstadoEntregaVO
  estadoPago: EstadoPagoVO
  items: PedidoItem[]
  total: Money
  totalPagado: Money
  pagos: PagoData[]
  fecha: Date
  fechaEntrega?: Date
  entregaNoAntesDe?: string
  /** #353: la oficina pidió recoger el botellón donde el cliente. */
  recogerBotellon?: boolean
  obs?: string
  idOrigen?: string
  fotoEntrega?: string
  gpsLat?: number
  gpsLng?: number
  gpsAccuracy?: number
  gpsJustificacion?: string
  entregadoConGps?: boolean
  entregadoAt?: Date
  codigoVisita?: string
  direccionEntrega?: string
  barrioEntrega?: string
  /** Ubicación del DESTINO del pedido (≠ GPS de comprobación `gpsLat/gpsLng`). */
  entregaLat?: number
  entregaLng?: number
  adminOverrideNota?: string
  adminOverrideBy?: string
  adminOverrideAt?: Date
  /** TEMPORAL-SIN-EMBARQUE(#472): repartidor responsable de la entrega de oficina. */
  entregadoPorId?: string
  offlineId?: string
  entregaOfflineId?: string
  anulacionOfflineId?: string
  cancelacionOfflineId?: string
  createdById?: string
}

export class Pedido {
  private constructor(private props: PedidoProps) {}

  static create(props: PedidoProps): Pedido {
    return new Pedido({ ...props })
  }

  // ── Getters ────────────────────────────────────────────────────────────

  get id(): PedidoId { return this.props.id }
  get numero(): number { return this.props.numero }
  get clienteId(): string { return this.props.clienteId }
  get negocioId(): string | undefined { return this.props.negocioId }
  get embarqueId(): string | undefined { return this.props.embarqueId }
  get canal(): CanalVO { return this.props.canal }
  get origen(): OrigenPedidoVO { return this.props.origen }
  get estadoEntrega(): EstadoEntregaVO { return this.props.estadoEntrega }
  get estadoPago(): EstadoPagoVO { return this.props.estadoPago }
  get items(): readonly PedidoItem[] { return this.props.items }
  get total(): Money { return this.props.total }
  get totalPagado(): Money { return this.props.totalPagado }
  get saldo(): Money { return calcularSaldo(this.props.total, this.props.totalPagado) }
  get pagos(): readonly PagoData[] { return this.props.pagos }
  get fecha(): Date { return this.props.fecha }
  get fechaEntrega(): Date | undefined { return this.props.fechaEntrega }
  get entregaNoAntesDe(): string | undefined { return this.props.entregaNoAntesDe }
  get recogerBotellon(): boolean { return this.props.recogerBotellon === true }
  /** undefined = el dato no se leyó (proyección parcial): la persistencia no debe tocar la columna. */
  get recogerBotellonLeido(): boolean | undefined { return this.props.recogerBotellon }
  get obs(): string | undefined { return this.props.obs }
  get idOrigen(): string | undefined { return this.props.idOrigen }
  get fotoEntrega(): string | undefined { return this.props.fotoEntrega }
  get gpsLat(): number | undefined { return this.props.gpsLat }
  get gpsLng(): number | undefined { return this.props.gpsLng }
  get gpsAccuracy(): number | undefined { return this.props.gpsAccuracy }
  get gpsJustificacion(): string | undefined { return this.props.gpsJustificacion }
  get entregadoConGps(): boolean | undefined { return this.props.entregadoConGps }
  get entregadoAt(): Date | undefined { return this.props.entregadoAt }
  get codigoVisita(): string | undefined { return this.props.codigoVisita }
  get direccionEntrega(): string | undefined { return this.props.direccionEntrega }
  get barrioEntrega(): string | undefined { return this.props.barrioEntrega }
  get entregaLat(): number | undefined { return this.props.entregaLat }
  get entregaLng(): number | undefined { return this.props.entregaLng }
  get adminOverrideNota(): string | undefined { return this.props.adminOverrideNota }
  get adminOverrideBy(): string | undefined { return this.props.adminOverrideBy }
  get adminOverrideAt(): Date | undefined { return this.props.adminOverrideAt }
  get entregadoPorId(): string | undefined { return this.props.entregadoPorId }
  /** #400: quién registró el pedido (sin valor en los generados automáticamente). */
  get createdById(): string | undefined { return this.props.createdById }
  get offlineId(): string | undefined { return this.props.offlineId }
  get entregaOfflineId(): string | undefined { return this.props.entregaOfflineId }
  get anulacionOfflineId(): string | undefined { return this.props.anulacionOfflineId }
  get cancelacionOfflineId(): string | undefined { return this.props.cancelacionOfflineId }

  /**
   * Copia PLANA y COMPLETA de las props del agregado. Es la ÚNICA forma de
   * reconstruir un Pedido modificado (`Pedido.create({ ...pedido.toProps(), x })`):
   * un spread de la instancia no copia nada (todo vive en `props`) y una lista
   * manual de campos se desincroniza al agregar columnas — ese fue el origen
   * de que una edición borrara `entregaOfflineId`/`anulacionOfflineId`/
   * `cancelacionOfflineId` (claves de idempotencia). Un test exige que cada
   * clave de `PedidoProps` sobreviva.
   */
  toProps(): PedidoProps {
    return { ...this.props, items: [...this.props.items], pagos: [...this.props.pagos] }
  }

  // ── Business Rules ─────────────────────────────────────────────────────

  puedeEntregar(): boolean {
    return this.props.estadoEntrega.canTransitionTo(EstadoEntregaVO.create('ENTREGADO'))
  }

  /**
   * TEMPORAL-SIN-EMBARQUE(#472): entrega registrada por la oficina sin pasar
   * por un embarque. Es la ÚNICA vía PENDIENTE|NO_ENTREGADO → ENTREGADO; la
   * tabla global de transiciones no cambia. EN_RUTA ya podía entregarse.
   */
  puedeEntregarOficina(): boolean {
    const e = this.props.estadoEntrega.get()
    return e === 'PENDIENTE' || e === 'NO_ENTREGADO' || e === 'EN_RUTA'
  }

  puedeCancelar(): boolean {
    return this.props.estadoEntrega.canTransitionTo(EstadoEntregaVO.create('CANCELADO'))
  }

  puedeAnular(): boolean {
    return this.props.estadoEntrega.equals(EstadoEntregaVO.create('ENTREGADO'))
  }

  puedeAsignarEmbarque(): boolean {
    return this.props.estadoEntrega.get() === 'PENDIENTE'
  }

  // ── State Mutations ────────────────────────────────────────────────────

  /**
   * Mark as EN_RUTA and assign to an embarque.
   */
  asignarEmbarque(embarqueId: string): void {
    if (!this.puedeAsignarEmbarque()) {
      throw new Error(`No se puede asignar embarque al pedido ${this.id.get()} en estado ${this.estadoEntrega.get()}`)
    }
    this.props = {
      ...this.props,
      embarqueId,
      estadoEntrega: EstadoEntregaVO.create('EN_RUTA'),
    }
  }

  /**
   * Remove from embarque and return to PENDIENTE.
   */
  desasignarEmbarque(): void {
    this.props = {
      ...this.props,
      embarqueId: undefined,
      estadoEntrega: EstadoEntregaVO.create('PENDIENTE'),
    }
  }

  /**
   * Suelta el pedido de su embarque SIN tocar el estado de entrega. Lo usa la
   * entrega por retiro del cliente (PR-1B): el pedido queda ENTREGADO pero ya no
   * forma parte de la carga que el vehículo debe rendir al cierre.
   */
  liberarEmbarque(): void {
    this.props = { ...this.props, embarqueId: undefined }
  }

  /**
   * Record delivery of items. Recalculates total based on delivered quantities.
   * Optionally accepts delivery metadata (photo URL, GPS, visit code).
   *
   * FIX MEDIUM (C-BIZ-5 + C-BIZ-6): El nuevo total se calcula con los
   * subtotalesEntregados. Si un pago previo era > nuevoTotal (parcial
   * después de descuentos), se clipea a nuevoTotal para no violar
   * chk_pedido_montopagado_le_total CHECK constraint.
   */
  entregar(
    entregas: Array<{ producto: ProductCode; cantidad: number; cantidadRegalo?: number }>,
    metadata?: {
      fotoEntrega?: string
      gpsLat?: number
      gpsLng?: number
      gpsAccuracy?: number
      gpsJustificacion?: string
      entregadoConGps?: boolean
      entregadoAt?: Date
      codigoVisita?: string
      entregaOfflineId?: string
      /** TEMPORAL-SIN-EMBARQUE(#472): entrega de oficina (ver `puedeEntregarOficina`). */
      desdeOficina?: boolean
    },
  ): void {
    if (!(metadata?.desdeOficina ? this.puedeEntregarOficina() : this.puedeEntregar())) {
      throw new Error(`Transición inválida: ${this.estadoEntrega.get()} → ENTREGADO`)
    }

    const previstas = new Map<ProductCode, PedidoItem>()
    for (const e of entregas) {
      const item = this.props.items.find(i => i.producto === e.producto)
      if (!item) {
        throw new Error(`Producto ${e.producto} no encontrado en pedido ${this.id.get()}`)
      }
      const prevista = previstas.get(e.producto) ?? item.cloneWithPrecio(item.precio, item.precioOrigen)
      prevista.entregar(e.cantidad, e.cantidadRegalo ?? 0)
      previstas.set(e.producto, prevista)
    }
    // Validar todas las líneas antes de aplicar cualquiera, incluidos regalos
    // y deltas repetidos del mismo producto: un rechazo conserva el pedido.
    for (const e of entregas) {
      const item = this.props.items.find(i => i.producto === e.producto)!
      item.entregar(e.cantidad, e.cantidadRegalo ?? 0)
    }

    // PR-1 (integridad de entrega parcial): la entrega FÍSICA no modifica la
    // obligación económica. `total` y `totalPagado` se conservan intactos; el
    // saldo canónico sigue siendo `total - totalPagado`. Antes se recalculaba
    // `total` con el valor de lo entregado y se recortaba `totalPagado` con
    // `min()` — eso destruía el prepago del faltante (ADR PR-1, docs/pedidos).
    const totalPedido = this.props.items.reduce((sum, i) => sum + i.cantidadFisicaPedida, 0)
    const totalEntregado = this.props.items.reduce((sum, i) => sum + i.cantidadFisicaEntregada, 0)
    const completo = totalEntregado >= totalPedido

    // Mientras falte cantidad el pedido NO está entregado: queda PENDIENTE
    // (re-planificable). Solo el cumplimiento total lo pasa a ENTREGADO.
    const nuevoEstadoEntrega = completo
      ? EstadoEntregaVO.create('ENTREGADO')
      : EstadoEntregaVO.create('PENDIENTE')

    this.props = {
      ...this.props,
      estadoEntrega: nuevoEstadoEntrega,
      // Una entrega parcial deja el pedido re-planificable: se desasigna del
      // embarque (mismo criterio que `procesarEntregaParcial` en el cierre).
      embarqueId: completo ? this.props.embarqueId : undefined,
      estadoPago: EstadoPagoVO.proyectar(
        this.props.total.toDecimal(),
        this.props.totalPagado.toDecimal(),
        nuevoEstadoEntrega.get(),
      ),
      fotoEntrega: metadata?.fotoEntrega || this.props.fotoEntrega,
      gpsLat: metadata?.gpsLat ?? this.props.gpsLat,
      gpsLng: metadata?.gpsLng ?? this.props.gpsLng,
      gpsAccuracy: metadata?.gpsAccuracy ?? this.props.gpsAccuracy,
      gpsJustificacion: metadata?.gpsJustificacion || this.props.gpsJustificacion,
      entregadoConGps: metadata?.entregadoConGps ?? this.props.entregadoConGps,
      // `entregadoAt` es el día de la entrega que CIERRA el pedido. Una entrega
      // parcial conserva la fecha previa; al completarse sin fecha explícita
      // avanza a ahora (antes se quedaba en el día de la primera parcial y el
      // pedido no contaba como entregado el día que realmente se completó).
      // Una fecha explícita (oficina, replay offline) siempre manda.
      entregadoAt: metadata?.entregadoAt ?? (completo ? new Date() : this.props.entregadoAt ?? new Date()),
      codigoVisita: metadata?.codigoVisita || this.props.codigoVisita,
      entregaOfflineId: metadata?.entregaOfflineId ?? this.props.entregaOfflineId,
    }
  }

  /**
   * TEMPORAL-SIN-EMBARQUE(#472): deja constancia de quién repartió (un solo
   * repartidor por pedido) y de quién registró la entrega desde la oficina.
   */
  registrarEntregaOficina(input: { repartidorId?: string; nota: string; adminId: string }): void {
    this.props = {
      ...this.props,
      entregadoPorId: input.repartidorId ?? this.props.entregadoPorId,
      adminOverrideNota: input.nota,
      adminOverrideBy: input.adminId,
      adminOverrideAt: new Date(),
    }
  }

  /**
   * Mark an admin override on the delivery (e.g. admin clears a GPS dispute).
   */
  marcarAdminOverride(nota: string, adminId: string): void {
    this.props = {
      ...this.props,
      adminOverrideNota: nota,
      adminOverrideBy: adminId,
      adminOverrideAt: new Date(),
    }
  }

  /**
   * Register a payment and recalculate payment state.
   *
   * FIX MEDIUM (C-BIZ-6): Rechaza overpayment. Antes, el método aceptaba
   * pagos que hacían totalPagado > total sin validar, lo que producía
   * saldo < 0 (violando chk_pedido_saldo_calc CHECK constraint en runtime).
   *
   * La política es: rechazar el pago si causaría overpayment directo.
   * Para overpayment con saldo a favor, el cliente tiene la opción de
   * usar `saldoFavor` en la creación del pedido (en CrearPedidoUseCase).
   *
   * Si el pago es parcial (nuevoTotalPagado <= total), se acepta.
   * Si igualaría exactamente, también.
   * Si excede, throw — el caller debe normalizar el pago o
   * registrar el excedente como saldoFavor manualmente.
   */
  registrarPago(pago: PagoData): void {
    if (this.props.estadoEntrega.isTerminal()) {
      throw new Error(`No se puede registrar pago en pedido ${this.id.get()} con estado ${this.props.estadoEntrega.get()}`)
    }

    const nuevosPagos = [...this.props.pagos, pago]
    const nuevoTotalPagadoCents = this.props.totalPagado.cents + Math.round(pago.monto * 100)

    // FIX C-BIZ-6: rechazo overpayment
    if (nuevoTotalPagadoCents > this.props.total.cents) {
      throw new Error(
        `Pago de ${pago.monto} excede el saldo del pedido. ` +
        `Total: ${this.props.total.toDecimal()}, ` +
        `Ya pagado: ${this.props.totalPagado.toDecimal()}, ` +
        `Saldo: ${this.saldo.toDecimal()}. ` +
        `Use saldoFavor para overpayments.`
      )
    }

    const nuevoTotalPagado = new Money(nuevoTotalPagadoCents)

    this.props = {
      ...this.props,
      pagos: nuevosPagos,
      totalPagado: nuevoTotalPagado,
      // G5.1: pagar un pedido no-entregado por su total → ANTICIPADO.
      estadoPago: EstadoPagoVO.proyectar(
        this.props.total.toDecimal(),
        nuevoTotalPagado.toDecimal(),
        this.props.estadoEntrega.get(),
      ),
    }
  }

  /**
   * Mark as CANCELADO. Resets totals. Returns cancellation data needed to
   * create a compensating NotaCredito (FIX CRITICAL C-BIZ-1).
   *
   * Previously: this method reset `total` to 0, then `CancelarPedidoUseCase`
   * created the NotaCredito with `monto = updated.total.toDecimal() = 0`.
   * Customers who had paid for a pedido lost their refund silently.
   *
   * Now: we return the amount actually paid (`totalPagado`) so the use case
   * creates the NotaCredito only for money that was actually received.
   */
  cancelar(offlineId?: string): { tuvoPagos: boolean; totalPagado: number } {
    if (!this.puedeCancelar()) {
      throw new Error(`No se puede cancelar pedido ${this.id.get()} en estado ${this.estadoEntrega.get()}`)
    }

    const tuvoPagos = this.props.totalPagado.cents > 0
    const totalPagado = this.props.totalPagado.toDecimal()

    this.props = {
      ...this.props,
      estadoEntrega: EstadoEntregaVO.create('CANCELADO'),
      estadoPago: EstadoPagoVO.create('ANULADO'),
      totalPagado: new Money(0),
      total: new Money(0),
      ...(offlineId ? { cancelacionOfflineId: offlineId } : {}),
    }

    return { tuvoPagos, totalPagado }
  }

  /**
   * Mark as ANULADO (only from ENTREGADO). Resets total, saldo and totalPagado to 0 (#512).
   */
  anular(offlineId?: string): { tuvoPagos: boolean; totalPagado: number } {
    if (!this.puedeAnular()) {
      throw new Error(`Solo se pueden anular pedidos ENTREGADOS. Estado actual: ${this.estadoEntrega.get()}`)
    }

    const tuvoPagos = this.props.totalPagado.cents > 0
    const totalPagado = this.props.totalPagado.toDecimal()

    this.props = {
      ...this.props,
      estadoEntrega: EstadoEntregaVO.create('ANULADO'),
      estadoPago: EstadoPagoVO.create('ANULADO'),
      totalPagado: new Money(0),
      // #512: igual que `cancelar()`, un pedido anulado queda con todos sus montos en 0
      // (el saldo es `total − totalPagado`). Lo cobrado ya se capturó arriba para la nota de crédito.
      total: new Money(0),
      ...(offlineId ? { anulacionOfflineId: offlineId } : {}),
    }

    return { tuvoPagos, totalPagado }
  }

  /**
   * Create a child order with undelivered items (for PARCIAL delivery).
   */
  crearPedidoHijo(numeroHijo: number): PedidoHijoData | null {
    if (this.props.items.some(i => i.faltanteRegalo > 0)) {
      throw new Error('REGALO_REQUIERE_ENTREGA_EN_PEDIDO_ORIGINAL')
    }
    const faltantes = this.props.items
      .filter(i => i.faltante > 0)
      .map(i => ({
        producto: i.producto,
        cantidad: i.faltante,
        precio: i.precio.toDecimal(),
      }))

    if (faltantes.length === 0) return null

    const totalHijo = faltantes.reduce((sum, f) => sum + importeLineaCentavos(f.precio, f.cantidad), 0) / 100

    return {
      numero: numeroHijo,
      clienteId: this.props.clienteId,
      canal: this.props.canal.get(),
      origen: this.props.origen.get(),
      total: totalHijo,
      items: faltantes,
      // FIX BAMBU-LOG-004: heredar negocioId y snapshot de dirección del
      // padre — ver comentario en PedidoHijoData.
      negocioId: this.props.negocioId,
      direccionEntrega: this.props.direccionEntrega,
      barrioEntrega: this.props.barrioEntrega,
      entregaLat: this.props.entregaLat,
      entregaLng: this.props.entregaLng,
    }
  }

  // ── Legacy Synchronization ───────────────────────────────────────────

  /**
   * Returns legacy field map for Prisma persistence.
   * This is a bridge method used by the infrastructure mapper.
   */
  toLegacyFields(): Record<string, number> {
    const result: Record<string, number> = {}

    const getCantPed = (code: ProductCode) =>
      this.props.items.find(i => i.producto === code)?.cantPedido ?? 0
    const getCantEnt = (code: ProductCode) =>
      this.props.items.find(i => i.producto === code)?.cantEntrega ?? 0
    const getPrecio = (code: ProductCode) =>
      this.props.items.find(i => i.producto === code)?.precio.toDecimal() ?? 0

    result.cPacaAguaPed = getCantPed('PACA_AGUA')
    result.cPacaHieloPed = getCantPed('PACA_HIELO')
    result.cBolsaAguaPed = getCantPed('BOLSA_AGUA')
    result.cBolsaHieloPed = getCantPed('BOLSA_HIELO')
    result.cPacaAguaEnt = getCantEnt('PACA_AGUA')
    result.cPacaHieloEnt = getCantEnt('PACA_HIELO')
    result.cBolsaAguaEnt = getCantEnt('BOLSA_AGUA')
    result.cBolsaHieloEnt = getCantEnt('BOLSA_HIELO')

    // Botellón split by canal
    const botellonCantPed = getCantPed('BOTELLON')
    const botellonCantEnt = getCantEnt('BOTELLON')
    if (this.props.canal.get() === 'PUNTO') {
      result.cBotellonFabPed = botellonCantPed
      result.cBotellonFabEnt = botellonCantEnt
    } else {
      result.cBotellonDomPed = botellonCantPed
      result.cBotellonDomEnt = botellonCantEnt
    }

    result.precioPacaAgua = getPrecio('PACA_AGUA')
    result.precioPacaHielo = getPrecio('PACA_HIELO')
    result.precioBolsaAgua = getPrecio('BOLSA_AGUA')
    result.precioBolsaHielo = getPrecio('BOLSA_HIELO')
    result.precioBotellonFab = this.props.canal.get() === 'PUNTO' ? getPrecio('BOTELLON') : 0
    result.precioBotellonDom = this.props.canal.get() === 'DOMICILIO' ? getPrecio('BOTELLON') : 0

    return result
  }
}
