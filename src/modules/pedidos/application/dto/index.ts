/**
 * Application Layer DTOs for Pedidos.
 */

import type { ProductCode } from '@/shared/domain'
import type { Canal, OrigenPedido, PagoData, FiadoStatus } from '../../domain/types'
import type { EntregaResuelta } from '../../domain/services/entrega-suficiencia.service'
import type { RegaloPedidoSolicitado } from '../services/regalo-pedido.service'

export type { EntregaResuelta }

export interface PedidoItemInput extends RegaloPedidoSolicitado {
  producto: ProductCode
  precioManual?: number
}

export interface CrearPedidoInput {
  clienteId: string
  negocioId?: string
  canal: Canal
  origen?: OrigenPedido
  items: PedidoItemInput[]
  /** #925: cotización que vio el operador (solo la creación de este pedido). */
  precioEsperado?: number
  preciosEsperados?: Array<{ producto: ProductCode; precio: number; origen: 'manual' | 'cliente' | 'volumen' | 'base' | 'recogida' }>
  pagos?: PagoData[]
  obs?: string
  fechaEntrega?: Date
  /** #836 F2b: hora acordada HH:MM (Bogotá) del día prometido. Requiere `fechaEntrega`. */
  entregaNoAntesDe?: string
  /** #353: recoger el botellón donde el cliente (solo domicilio con botellón). */
  recogerBotellon?: boolean
  /**
   * ADR-VENTA-RUTA-ENTREGA-POSTERIOR-001: solo aplica a venta rápida.
   * `undefined` / `true` → entrega inmediata (ENTREGADO, comportamiento histórico).
   * `false` → "entregar después": el pedido queda PENDIENTE (entra al planificador)
   * y `estadoPago` se proyecta a ANTICIPADO si vino prepago total. El route sólo
   * lo propaga con el flag `NEXT_PUBLIC_VENTA_RUTA_ENTREGA_POSTERIOR` activo.
   */
  entregado?: boolean
  /**
   * G11 (decisión PO 2026-09-06, "B. Nueva demanda"): id del Pedido que
   * originó esta nueva demanda, cuando corresponde. Puramente de
   * trazabilidad — este Pedido nace independiente, con su propio ciclo de
   * vida (no hereda cantidad/pago/estado del original).
   */
  pedidoOrigenId?: string
  clienteNuevo?: {
    nombre: string
    apellido?: string
    telefono: string
    direccion?: string
    barrio?: string
    fuente?: string
  }
  actualizarCliente?: {
    direccion?: string
    barrio?: string
  }
  /**
   * Snapshot de dirección puntual del pedido (no toca Cliente/Negocio).
   * Se persiste en Pedido.direccionEntrega/barrioEntrega solo si difiere
   * de la dirección resuelta en vivo (negocio gana, fallback cliente) —
   * ver CrearPedidoUseCase.
   */
  direccionEntrega?: string
  barrioEntrega?: string
  /** Ubicación del DESTINO (≠ GPS de comprobación de entrega). Ambas o ninguna. */
  entregaLat?: number
  entregaLng?: number
  /**
   * TEMPORAL-SIN-EMBARQUE(#535): repartidor que vendió en la calle. Solo para una venta rápida
   * a domicilio; queda como `entregadoPorId` y la venta nace con `entregadoAt` (comisión sin embarque).
   */
  vendidoPorId?: string
  /** Hasta cuándo promete pagar el cliente real que queda debiendo en una venta en ruta. */
  promesaPagoFecha?: Date
  createdById?: string
  createdByRole?: string
  /** Permiso vigente consultado en servidor; nunca proviene del cliente HTTP. */
  puedeAutorizarPrecioBajoMinimo?: boolean
  // Offline-first: id generado por el cliente para dedup al reenviar
  offlineId?: string
  /**
   * F2 (Excepciones de Crédito): id de una `PedidoExcepcionCredito`
   * AUTORIZADA que el caller afirma tener para esta operación. Se valida
   * (solo lectura) dentro de `GetFiadoStatusUseCase` y, si es válida, se
   * consume atómicamente (una sola vez) al crear el Pedido.
   */
  excepcionId?: string
}

export interface ActualizarPedidoInput {
  pedidoId: string
  items?: PedidoItemInput[]
  estadoEntrega?: string
  obs?: string
  actualizarCliente?: {
    direccion?: string
    barrio?: string
  }
  /** Snapshot de dirección puntual del pedido — ver CrearPedidoInput. */
  direccionEntrega?: string
  barrioEntrega?: string
  /** Ubicación del destino: undefined = no se toca; ambas null = quitarla. */
  entregaLat?: number | null
  entregaLng?: number | null
  /** Quién dispara la actualización — usado para auditar cambios de dirección. */
  usuarioId?: string
  /** Rol de sesión, nunca del cuerpo de la petición. */
  usuarioRol?: string
  /** Permiso vigente consultado en servidor; nunca proviene del cliente HTTP. */
  puedeAutorizarPrecioBajoMinimo?: boolean
  /** #353: marcar (true) o quitar (false) la recogida del botellón; undefined = no se toca. */
  recogerBotellon?: boolean
  offlineId?: string
  /** Metadata forense: vincula la actualización a un Caso de antifraude. */
  casoId?: string
}

/**
 * TEMPORAL-SIN-EMBARQUE(#472): datos de una entrega que la oficina registra sin
 * embarque. Su presencia activa las reglas de la entrega de oficina.
 */
export interface EntregaOficinaInput {
  precisionFecha?: 'DIA' | 'INSTANTE'
  /** Repartidor responsable. Obligatorio en DOMICILIO; un solo repartidor por pedido. */
  repartidorId?: string
  /** Quién recibió el dinero. Obligatorio si hay cobro; sin valor por defecto. */
  recibioDinero?: 'REPARTIDOR' | 'OFICINA'
  /** Cuándo se entregó (no futura, hasta 7 días atrás, no un día ya cerrado). */
  fechaEntrega: Date
  /** Si se omitió en el envío, el reloj del servidor no forma parte de la clave de reintento. */
  fechaEntregaGenerada?: boolean
  /** Nota del administrador (queda en `adminOverrideNota`). */
  nota?: string
  /** Hasta cuándo promete pagar el saldo. Obligatoria si queda debiendo. */
  promesaPagoFecha?: Date
}

export interface EntregarPedidoInput {
  pedidoId: string
  /** Actor que ejecuta la entrega — propagado a logAudit de la reconexión N2 (obligacion-guard). */
  actorId?: string
  itemsEntregados: Array<{ producto: ProductCode; cantidad: number; cantidadRegalo?: number }>
  actorRepartidor?: boolean
  /** Huella del comando validado antes de resolver/subir pruebas (solo servidor). */
  huellaComandoRuta?: string
  cantidadesEsperadas?: Array<{ producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido: number; cantRegaloEntrega: number; precio?: number }>
  saldoEsperado?: number
  clienteEsperado?: string
  reduccionSolicitada?: { aceptadoPor: string; motivo: string }
  pagos?: PagoData[]
  // ADR-PAGO-EMBARQUE-CAPTURA-001: embarque de captura del cobro. Obligatorio
  // si `pagos` trae montos; nunca se deriva de `Pedido.embarqueId`.
  embarqueId?: string
  /**
   * PR-1B (Adenda v1.2 §3.2): misión cuyo vehículo sacó el producto. Si viene y
   * el embarque usa el modo de entrega viva, la entrega escribe un
   * `EmbarqueMovimiento.ENTREGA` atribuido en la misma transacción. Distinto de
   * `embarqueId` (captura de dinero). Requiere `offlineId`.
   */
  embarqueEntregaId?: string
  /**
   * El cliente retiró el pedido (oficina/mostrador) en vez de recibirlo del
   * vehículo: se marca entregado y se SUELTA del embarque en la misma
   * transacción; no se anota salida física ni se exige GPS/foto. Incompatible
   * con `embarqueEntregaId`.
   */
  clienteRetiro?: boolean
  /**
   * Antifraude (#318, opción A del PO): quien reparte no crea crédito por su
   * cuenta. Si la entrega queda con saldo y la oficina no aceptó la deuda de
   * antemano (`Pedido.promesaPagoFecha`), se rechaza con `FIADO_NO_AUTORIZADO`.
   * La route lo activa para REPARTIDOR / trabajadores con moto; la oficina no lo usa.
   */
  exigirDeudaAceptada?: boolean
  fotoEntrega?: string
  gpsLat?: number
  gpsLng?: number
  gpsAccuracy?: number
  gpsJustificacion?: string
  entregadoConGps?: boolean
  entregadoAt?: string
  codigoVisita?: string
  offlineId?: string
  /** TEMPORAL-SIN-EMBARQUE(#472): activa la entrega de oficina sin embarque. */
  oficina?: EntregaOficinaInput
}

export interface AnularPedidoInput {
  pedidoId: string
  motivo?: string
  offlineId?: string
  /** Quien anula: autor del movimiento de saldo a favor (#577). Obligatorio solo si el pedido tiene crédito que restar. */
  actorId?: string
  /** #1029 HU-05: rol de quien anula. Con comisión afectada o día cerrado solo ADMIN. */
  actorRol?: string
  /** #1029 HU-05: decisión del ADMIN cuando la anulación baja la comisión de un repartidor. */
  decisionComision?: 'CONSERVA' | 'NO_CORRESPONDE'
  /** #1029 HU-05: huella del impacto que vio quien anula; si cambió, se pide revisar de nuevo. */
  impactoToken?: string
}

export interface CancelarPedidoInput {
  pedidoId: string
  motivo?: string
  offlineId?: string
  /** Quien anula: autor del movimiento de saldo a favor (#577). Obligatorio solo si el pedido tiene crédito que restar. */
  actorId?: string
}

export interface ListarPedidosInput {
  /** Restringe a un conjunto explícito de IDs (ej. vista "en riesgo"). */
  id?: string[]
  clienteId?: string
  desde?: Date
  hasta?: Date
  estadoEntrega?: string[]
  estadoPago?: string[]
  origen?: string[]
  /** `null` filtra explícitamente "sin embarque asignado". */
  embarqueId?: string | null
  /** Canal canónico (`PUNTO` | `DOMICILIO`). G6. */
  canal?: string[]
  /** @deprecated legacy — usar `canal`. */
  tipo?: string[]
  /** Server-side tab scope: isolates Pedidos/Fiados/Alertas datasets. */
  scope?: 'fiados' | 'alertas'
  /** Fase 8 F8-i — faceta "Solo habituales": solo pedidos que SON realmente
   *  recurrentes (`origen='RECURRENTE'`). No confundir con "el contexto tiene
   *  recurrencia activa" (eso es el indicador del peek). */
  conRecurrencia?: boolean
  page?: number
  pageSize?: number
  all?: boolean
}

export interface FacturaDTOSnapshot {
  id: string
  numero: string
  estado: string
  total: number
  saldo: number
  abonos: Array<{
    id: string
    numero: string
    monto: number
    metodoPago: string
    fecha: string
  }>
}

export interface PedidoResumenDTO {
  id: string
  numero: number
  clienteId: string
  negocioId?: string
  embarqueId?: string | null
  canal: string
  origen: string
  estado: string
  estadoEntrega: string
  estadoPago: string
  total: number
  totalPagado: number
  saldo: number
  fecha: string
  fechaEntrega?: string
  /** #836 F2b: hora acordada HH:MM (Bogotá) del día prometido. */
  entregaNoAntesDe?: string | null
  /** #353: la oficina pidió recoger el botellón donde el cliente. */
  recogerBotellon?: boolean
  obs?: string
  direccionEntrega?: string | null
  barrioEntrega?: string | null
  entregaLat?: number | null
  entregaLng?: number | null
  offlineId?: string | null
  gpsAccuracy?: number | null
  gpsJustificacion?: string | null
  entregadoConGps: boolean
  entregadoAt?: string | null
  adminOverrideNota?: string | null
  adminOverrideBy?: string | null
  adminOverrideAt?: string | null
  /** TEMPORAL-SIN-EMBARQUE(#472) */
  entregadoPorId?: string | null
  // Legacy price fields (for backward compat with UI and tests)
  precioPacaAgua: number
  precioPacaHielo: number
  precioBotellonFab: number
  precioBotellonDom: number
  precioBolsaAgua: number
  precioBolsaHielo: number
  cPacaAguaPed: number
  cPacaHieloPed: number
  cBotellonFabPed: number
  cBotellonDomPed: number
  cBolsaAguaPed: number
  cBolsaHieloPed: number
  cPacaAguaEnt: number
  cPacaHieloEnt: number
  cBotellonFabEnt: number
  cBotellonDomEnt: number
  cBolsaAguaEnt: number
  cBolsaHieloEnt: number
  items: Array<{
    producto: string
    cantPedido: number
    cantEntrega: number
    /** #795: aditivo; ausente en cachés anteriores equivale a cero. */
    cantRegaloPedido?: number
    cantRegaloEntrega?: number
    precio: number
    subtotal: number
    precioOrigen: string
  }>
  pagos: Array<{
    metodo: string
    monto: number
  }>
  /**
   * ADR-PAGO-REPORTADO-CONFIRMADO-001 §5 — señales ORTOGONALES a `estadoPago`:
   * un pedido puede estar `PAGADO` (saldo 0) y aún así tener alguna de estas.
   */
  pagoReportadoPendiente: boolean
  pagoDiscrepante: boolean
  factura?: FacturaDTOSnapshot | null
}

export interface CrearPedidoResult {
  pedido: PedidoResumenDTO
  clienteId: string
  // FIX F-N10: indica si la creación fue dedup'd (pedido ya existía por offlineId)
  deduped?: boolean
  /** F2: id de la `PedidoExcepcionCredito` consumida por este Pedido, si aplicó una. */
  excepcionCreditoConsumida?: string
  /** #1243: el dinero recibido pagó primero fiados más antiguos del cliente. Solo cuando pasó. */
  cobroFiadosAnteriores?: CobroFiadosAnterioresDTO
}

/** #1243: reparto del dinero recibido al crear el pedido (para el aviso «Venta guardada»). Montos en pesos. */
export interface CobroFiadosAnterioresDTO {
  pagados: Array<{ pedidoId: string; numero: number; fecha: string; montoAplicado: number; saldoRestante: number }>
  montoRecibido: number
  alPedidoNuevo: number
  saldoPedidoNuevo: number
  saldoFavorAcreditado: number
}

// ─── Peek (Fase 4b del Hub) — datos de la capa 2 del peek contextual ─────────
// Se añaden a la respuesta de GET /api/pedidos/[id] (aditivo). Solo lectura.

export interface PedidoPeekExtras {
  pendienteN2: {
    id: string
    producto: string
    remanente: number
    estado: string
    actividades: Array<{
      id: string
      tipo: string
      cantidad: number
      cantidadCumplida: number
      estado: string
      modo: string | null
      embarqueId: string | null
    }>
  } | null
  embarqueResumen: { id: string; numeroDia: number; estado: string; repartidor: string | null } | null
  pedidosVinculados: Array<{ id: string; numero: number; rol: 'demanda' | 'origen'; total: number; estadoEntrega: string }>
  casosAbiertos: Array<{ id: string; alertaTipo: string; severidad: string; status: string }>
  /**
   * Evidencia de la entrega — dato PROPIO del Pedido (§6.2, Fase 7-ii).
   * `null` salvo que `estadoEntrega === 'ENTREGADO'`. Solo lectura.
   */
  entregaResumen: {
    fecha: string | null
    gpsLat: number | null
    gpsLng: number | null
    fotoUrl: string | null
  } | null
  /**
   * "Pedido habitual" del contexto de este pedido (Fase 8 F8-0). Resuelto por
   * la regla Q4: negocio si `pedido.negocioId`, si no cliente. `null` si el
   * contexto no tiene plantilla. Solo lectura — la palabra "plantilla" no se
   * expone en la UI.
   */
  recurrencia: {
    id: string
    cadaNDias: number
    canal: string
    activo: boolean
    proximaFecha: string | null
    productos: Array<{ producto: string; cantidad: number }>
  } | null
}

export interface EntregarPedidoResult {
  pedido: PedidoResumenDTO
  hijo?: PedidoResumenDTO
  // FIX F-N7: indica si la entrega fue dedup'd (pedido ya estaba ENTREGADO)
  deduped?: boolean
  /** Embarque del que se soltó el pedido por retiro del cliente (para avisar/refrescar). */
  embarqueLiberadoId?: string
  /**
   * `deduped` por un pedido que OTRO envío ya había entregado, y este envío traía
   * cobros que no se registraron: el dinero cobrado en la puerta no puede perderse
   * en silencio, la pantalla debe avisar para registrarlo por el flujo de cobro.
   */
  pagosNoAplicados?: boolean
  /**
   * #1203: el cobro de la entrega de oficina pagó primero otras deudas del cliente (reparto por antigüedad).
   * Ausente si todo el cobro fue al pedido que se entrega (camino anterior).
   */
  cobroOtrasDeudas?: {
    pagosAplicados: Array<{ pedidoId: string; numero: number; montoAplicado: number; saldoRestante: number }>
    culminados: Array<{ pedidoId: string; numero: number }>
    saldoFavorAcreditado: number
  }
}

// ─── Preview (Fase 4, prerequisito del blueprint — BRECHA §9.1) ───────────────
// Read-only. NUNCA persiste ni modifica ninguna entidad.
// Contrato normativo: docs/pedidos/02-api-contract-pedidos.md.

export interface PreviewPedidoInput {
  /** #353: recoger el botellón donde el cliente (solo domicilio con botellón). */
  recogerBotellon?: boolean
  /** Obligatorio salvo que venga `clienteNuevo` (B-19, #346). */
  clienteId?: string
  /**
   * Cliente que se va a crear en el commit. El preview no lo crea: lo resuelve
   * igual que `CrearPedidoUseCase` (mismo teléfono ⇒ ese cliente; si no, un
   * cliente sin historial).
   */
  clienteNuevo?: {
    nombre: string
    apellido?: string
    telefono: string
    direccion?: string
    barrio?: string
    fuente?: string
  }
  negocioId?: string
  canal?: 'PUNTO' | 'DOMICILIO'
  origen?: 'PEDIDO' | 'VENTA_RAPIDA'
  items: PedidoItemInput[]
  pagos?: Array<{ metodo: 'EFECTIVO' | 'TRANSFERENCIA' | 'NEQUI' | 'DAVIPLATA' | 'BONO'; monto: number }>
  entregado?: boolean
  /** snapshot de dirección/barrio que el usuario capturó para ESTE pedido (gana sobre negocio/cliente). */
  direccionEntrega?: string | null
  barrioEntrega?: string | null
  entregaLat?: number | null
  entregaLng?: number | null
  pedidoOrigenId?: string
  /** #542: venta en ruta — no se exige dirección/ubicación de entrega. */
  ventaEnRuta?: boolean
  /** #408: clave del borrador; el reintento del mismo borrador no cuenta como venta repetida. */
  borradorId?: string
  /** modo edición: preview de un PUT declarativo de items sobre un pedido existente. */
  pedidoId?: string
  /** userId de la sesión — lo inyecta la route, no viene del body. */
  actorId: string
  /** Rol de sesión, nunca del cuerpo de la petición. */
  actorRol?: string
  /** F2 (Excepciones de Crédito): ver `CrearPedidoInput.excepcionId`. */
  excepcionId?: string
}

export interface PreviewCalculationItem {
  producto: string
  cantidad: number
  /** #795: unidades gratuitas; no participan en subtotal ni escalas de precio. */
  cantidadRegalo?: number
  /** Precio final de Pricing — ya incluye recargo de domicilio si aplica. */
  precioUnitario: number
  /** precioUnitario × cantidad. */
  subtotal: number
  precioOrigen: 'manual' | 'cliente' | 'volumen' | 'base' | 'recogida'
}

export interface PreviewPedidoResult {
  calculation: {
    items: PreviewCalculationItem[]
    /** total − recargoDomicilio. */
    subtotal: number
    recargoDomicilio: number
    /** Σ items[].subtotal. */
    total: number
    /** Σ normalizarPagos(request.pagos, total).pagosAplicados. */
    totalPagado: number
    /** calcularSaldo(total, totalPagado). */
    saldoProyectado: number
    /** normalizarPagos(request.pagos, total).excedente — iría a Cliente.saldoFavor en el commit. Edición: 0. */
    saldoFavorProyectado: number
    /** Creación: PENDIENTE/ENTREGADO. Edición: el estadoEntrega actual del pedido (no cambia). */
    estadoEntregaProyectado: 'PENDIENTE' | 'EN_RUTA' | 'ENTREGADO' | 'NO_ENTREGADO'
    estadoPagoProyectado: 'PENDIENTE' | 'PARCIAL' | 'PAGADO' | 'ANTICIPADO' | 'VENCIDO'
  }
  permissions: {
    canCreate: boolean
    canSetManualPrice: boolean
  }
  allowedActions: Array<'crear' | 'crear-y-enviar-a-ruta' | 'actualizar'>
  warnings: Array<{ code: string; message: string; field?: string }>
  /** #408: venta igual registrada hace pocos segundos (aviso, no bloqueo). */
  ventaRepetida?: { id: string; numero: number; haceSegundos: number }
  /**
   * #1243: el dinero de esta venta paga primero los fiados más antiguos del cliente. Solo viene si el cliente debe
   * otros pedidos y hay pago; sin él la pantalla queda como siempre. `calculation` sigue sin este reparto (la promesa,
   * el crédito y el permiso se deciden con el pago frente al valor de esta venta, como al guardar).
   */
  repartoFiados?: RepartoFiadosPreviewDTO
  riskSignals: Array<{ tipo: string; severidad: 'BAJA' | 'MEDIA' | 'ALTA'; detalle: string }>
  /**
   * F2: mismo campo que expone `GetFiadoStatusUseCase` — el preview lo
   * repropaga tal cual, no lo reinterpreta. Presente solo si se pasó
   * `excepcionId` y la excepción resultó válida (por eso `errorDeuda` viene
   * `null` y `canCreate` no se bloqueó por límite de fiados).
   */
  excepcionAplicada?: FiadoStatus['excepcionAplicada']
  /** P0-3: hay excepción autorizada pero no cubre esta operación (vencida / saldo mayor al autorizado). */
  excepcionNoAplica?: FiadoStatus['excepcionNoAplica']
  /**
   * P0-3 (#357): situación de crédito del cliente para esta operación, tal cual
   * la calcula la Autoridad de Crédito (F1) — sirve al panel "Límite de crédito"
   * del Hub. Solo se emite al crear para un cliente real (no anónimo, no nuevo,
   * no en edición). `bloqueado` = la operación NO puede crearse por límite.
   */
  credito?: {
    limite: number
    abiertos: number
    saldoAbierto: number
    saldoOperacion: number
    abiertosDespues: number
    saldoDespues: number
    bloqueado: boolean
    /** por qué se bloquea (solo con `bloqueado`): límite de fiados o cliente bloqueado por deuda vencida. */
    causa?: 'LIMITE' | 'CLIENTE_BLOQUEADO'
  }
  /**
   * Suficiencia de la información de entrega (docs/pedidos/entrega-suficiencia-plan.md).
   * `PreviewPedidoUseCase` SIEMPRE la emite; opcional en el tipo solo para no
   * romper fixtures parciales de test (un `undefined` = no bloquea).
   */
  entrega?: EntregaResuelta
  requiresAuthorization: boolean
  authorizationPolicy?: string
  auditPreview: {
    actor: string
    accion: 'CREAR_PEDIDO' | 'ACTUALIZAR_PEDIDO'
    recurso: 'Pedido (nuevo)' | 'Pedido (edición)'
    valoresRelevantes: {
      total: number
      clienteId: string
      canal: string
      origen: string
      tienePrecioManual: boolean
    }
  }
}

/** #1243: reparto del pago entre los fiados anteriores y la venta nueva, tal como lo hará el servidor al guardar. */
export interface RepartoFiadosPreviewDTO {
  anteriores: Array<{ pedidoId: string; numero: number; fecha: string; montoAplicado: number; saldoRestante: number }>
  /** Lo que recibe la venta nueva. */
  alPedido: number
  /** Lo que la venta nueva queda debiendo (después del saldo a favor y de este reparto). */
  saldoPedido: number
  /** Lo que sobra tras pagar todo: saldo a favor. */
  sobrante: number
  /** Deuda exigible del cliente antes de guardar, y toda su deuda después (incluida la venta nueva). */
  deudaAntes: number
  deudaDespues: number
  /** Huella de las deudas leídas: si cambia entre dos vistas previas, otro usuario cobró mientras tanto. */
  version: string
  /** #1039: nombre del negocio cuyas deudas se reparten (el del pedido nuevo). Ausente o null: deudas sin negocio o
   *  del titular entero; la pantalla nombra al cliente. */
  grupoNombre?: string | null
}
