import type { PreviewPedidoResult } from '@/modules/pedidos/application/dto'

/** ALS §8 — de dónde salió el valor de un campo. */
export type ValueOrigin = 'USER' | 'HISTORY' | 'RULE' | 'CALCULATION' | 'DEFAULT'

export type ProductoCodigo = 'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON' | 'BOLSA_AGUA' | 'BOLSA_HIELO'

export interface DraftItem {
  producto: ProductoCodigo
  cantidad: number
  cantidadRegalo?: number
  precioManual?: number
}

export interface DraftPago {
  metodo: 'EFECTIVO' | 'TRANSFERENCIA' | 'NEQUI' | 'DAVIPLATA' | 'BONO'
  monto: number
}

/** El borrador de la operación — lo que el usuario está componiendo. */
export interface DraftClienteNuevo {
  nombre: string
  apellido?: string
  telefono: string
  direccion?: string
  barrio?: string
  fuente?: string
}

export interface DraftPedido {
  clienteId: string | null
  /**
   * B-19 (#346): cliente que se creará en el commit. Solo existe cuando no hay
   * `clienteId` y el formulario ya tiene nombre y teléfono: con eso el
   * servidor puede calcular el preview (no se crea nada hasta confirmar).
   */
  clienteNuevo?: DraftClienteNuevo
  negocioId: string | null
  canal: 'PUNTO' | 'DOMICILIO'
  origen: 'PEDIDO' | 'VENTA_RAPIDA'
  /**
   * TEMPORAL-SIN-EMBARQUE(#535): «venta en ruta». El origen se queda en VENTA_RAPIDA aunque el
   * comprador sea un cliente real (nace entregada y a domicilio), y el servidor exige repartidor.
   */
  ventaEnRuta?: boolean
  items: DraftItem[]
  pagos: DraftPago[]
  /**
   * "Pagar completo" con este método: el pago **sigue al total** que calcula
   * el backend (si cambian cantidades o precios, se re-sincroniza al llegar
   * el preview). `null`/ausente = el usuario armó los pagos a mano.
   */
  pagoCompleto?: DraftPago['metodo'] | null
  entregado?: boolean
  obs?: string
  /** Captura de compromiso de entrega, independiente de los cálculos del preview. */
  programacionFecha?: string
  programacionHora?: string
  direccionEntrega?: string
  barrioEntrega?: string
  /** Ubicación propia del pedido (destino de la entrega). NUNCA es el GPS de comprobación. */
  entregaLat?: number | null
  entregaLng?: number | null
  /** DOMICILIO sin negocio: si true, la dirección puntual NO se persiste al Cliente. */
  soloParaEstePedido?: boolean
  /**
   * P1-4 (#419): el usuario pidió explícitamente guardar la dirección/barrio
   * escritos como los del cliente. Por defecto (ausente/false) lo escrito es
   * SOLO de este pedido y nunca modifica Cliente/Negocio.
   */
  guardarDireccionEnCliente?: boolean
  /** G11.B — trazabilidad cuando el flujo es "nueva demanda". */
  pedidoOrigenId?: string
  /**
   * P0-3 (#357): excepción de crédito AUTORIZADA para este cliente. Viaja al
   * preview (que levanta el bloqueo si la excepción cubre la operación) y al
   * crear (que la consume una sola vez).
   */
  excepcionId?: string
  /**
   * #353: la oficina marca que el repartidor recoge el botellón donde el cliente (precio «Domicilio con
   * recogida»). Solo cuenta a domicilio y con botellón; ver `recogerBotellonEfectivo`.
   */
  recogerBotellon?: boolean
}

/**
 * Máquina de estados de UI (ALS §6). Es la **ruta máxima**; el reducer la
 * recorre de forma adaptativa (una operación normal salta REVIEW_REQUIRED /
 * AUTHORIZATION_REQUIRED).
 */
export type WorkspacePhase =
  | 'EMPTY'
  | 'CONTEXT_READY'
  | 'DRAFTING'
  | 'PREVIEW_READY'
  | 'REVIEW_REQUIRED'
  | 'AUTHORIZATION_REQUIRED'
  | 'COMMITTING'
  | 'COMMITTED'

export type WorkspaceErrorKind =
  | 'VALIDATION_ERROR'
  | 'CONFLICT_ERROR'
  | 'NETWORK_ERROR'
  | 'AUTHORIZATION_ERROR'

export interface WorkspaceState {
  phase: WorkspacePhase
  /** Identidad monotónica de la cotización dentro de este workspace. */
  previewRevision: number
  /** La edición excluye pagos del request. */
  previewPedidoId?: string
  draft: DraftPedido
  /** procedencia por campo/producto (ALS §8). */
  valueOrigins: Record<string, ValueOrigin>
  /** resultado del último preview del backend, o null si el draft cambió. */
  preview: PreviewPedidoResult | null
  /** Última entrega del mismo destino; SOLO presentación durante recálculo. */
  entregaVisual?: PreviewPedidoResult['entrega']
  /**
   * Últimos avisos/señales de riesgo del MISMO comprador; SOLO presentación
   * mientras se recalcula (#1082), para que el formulario no se encoja y
   * crezca en cada edición. Nunca habilita acciones: `canCommit` mira `preview`.
   */
  riesgoVisual?: Pick<PreviewPedidoResult, 'warnings' | 'riskSignals'>
  /** Identidad de selección, también invalida links pendientes al cambiar comprador/tienda. */
  destinoRevision: number
  /** true mientras el preview está en vuelo. */
  previewPending: boolean
  /** códigos con precio manual muy bajo ya confirmado por el usuario (ALS §5). */
  precioBajoConfirmado: Record<string, boolean>
  /** motivo capturado en el paso REVIEW_REQUIRED (flujo de acción sensible, ALS §10). */
  reviewMotivo: string
  /**
   * B-20 (#347): el último preview falló por RED (no por una respuesta del
   * servidor). Permite guardar el borrador de un pedido NUEVO sin conexión
   * (se encola con su clave de borrador); el servidor valida todo al sincronizar.
   * Se conserva al editar solo los pagos de ese mismo pedido; una respuesta
   * vigente del servidor o un cambio de los demás datos lo invalida.
   */
  sinConexion: boolean
  error: { kind: WorkspaceErrorKind; message: string } | null
}

export type WorkspaceAction =
  | { type: 'SET_CLIENTE'; clienteId: string; negocioId?: string | null }
  | { type: 'CLEAR_CLIENTE' }
  /** `undefined` = sin excepción (se pidió una nueva o se cambió de cliente). */
  | { type: 'SET_EXCEPCION'; excepcionId: string | undefined }
  /** `undefined` = el formulario de cliente nuevo no está completo (o se cerró). */
  | { type: 'SET_CLIENTE_NUEVO'; clienteNuevo: DraftClienteNuevo | undefined }
  | { type: 'SET_NEGOCIO'; negocioId: string | null; direccion?: string | null; barrio?: string | null }
  | { type: 'SET_CANAL'; canal: 'PUNTO' | 'DOMICILIO' }
  | { type: 'SET_SOLO_PARA_ESTE_PEDIDO'; value: boolean }
  | { type: 'SET_GUARDAR_DIRECCION_EN_CLIENTE'; value: boolean }
  | { type: 'SET_ITEM_CANTIDAD'; producto: ProductoCodigo; cantidad: number }
  | { type: 'SET_ITEM_REGALO'; producto: ProductoCodigo; cantidad: number }
  | { type: 'SET_ITEM_PRECIO_MANUAL'; producto: ProductoCodigo; precioManual: number | undefined }
  | { type: 'CONFIRMAR_PRECIO_BAJO'; producto: ProductoCodigo }
  | { type: 'SET_PAGOS'; pagos: DraftPago[] }
  /** cobra el total completo con un método (sigue al total del preview). */
  | { type: 'PAGAR_COMPLETO'; metodo: DraftPago['metodo']; total?: number }
  | { type: 'SET_ENTREGADO'; entregado: boolean }
  | { type: 'SET_RECOGER_BOTELLON'; recoger: boolean }
  | { type: 'SET_OBS'; obs: string }
  | { type: 'SET_PROGRAMACION'; fecha: string; hora: string }
  | { type: 'SET_DIRECCION'; direccion: string; barrio: string }
  | { type: 'SET_UBICACION'; lat: number | null; lng: number | null; destinoRevision?: number }
  /** flujo "Repetir" — aplica varios campos de una con su procedencia. */
  | { type: 'APPLY_PROPOSAL'; draft: Partial<DraftPedido>; origins: Record<string, ValueOrigin> }
  /** #925: refrescar cotización remota tras cambios externos de tarifas. */
  | { type: 'REVALIDATE_PREVIEW' }
  | { type: 'PREVIEW_PENDING'; revision: number }
  | { type: 'PREVIEW_RECEIVED'; preview: PreviewPedidoResult; revision: number }
  | { type: 'PREVIEW_ERROR'; kind: WorkspaceErrorKind; message: string; revision: number }
  | { type: 'COMMIT_START' }
  | { type: 'COMMIT_SUCCESS' }
  | { type: 'COMMIT_CONFLICT'; message: string }
  | { type: 'COMMIT_ERROR'; message: string }
  | { type: 'ACKNOWLEDGE_REVIEW'; motivo: string }
  /** "Volver a editar" desde REVIEW_REQUIRED — sin aplicar la revisión. */
  | { type: 'RETURN_TO_DRAFTING' }
  | { type: 'RESET'; draft?: Partial<DraftPedido> }
