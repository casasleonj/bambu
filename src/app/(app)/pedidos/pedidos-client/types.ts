import type { RiesgoOperativo } from "@/lib/pedidos-riesgo-operativo"
import type { ResumenFiadosAnteriores } from "@/lib/fiados-anteriores-pedido"

export interface PedidoItem {
  producto: string
  cantPedido: number
  cantEntrega: number
  cantRegaloPedido?: number
  cantRegaloEntrega?: number
  precio: number
  subtotal: number
  precioOrigen?: string
  /** Solo en el detalle (GET /api/pedidos/[id]): un admin autorizó el precio manual. */
  autorizadoPorAdmin?: boolean
  /** Tramo de volumen aplicado (solo detalle; null si no se puede confirmar). */
  tramoVolumen?: { cantMin: number; cantMax: number | null } | null
}

/** #617: una corrección de la fecha efectiva de un cobro (append-only). */
export interface CorreccionFechaPago {
  id: string
  fechaAnterior: string
  fechaNueva: string
  motivo: string
  corregidoAt: string
  corregidoPor: string
}

export interface PagoDetalle {
  id: string
  metodo: string
  monto: number
  /** Fecha de REGISTRO del pago (concilia la caja; nunca cambia). */
  fecha: string
  confirmacion: string | null
  /** #617: cuándo se cobró de verdad; `null`/ausente = el mismo instante del registro. */
  ocurridoAt?: string | null
  /** #617: viene de una regularización formal (#402): su fecha no se edita desde el detalle. */
  regularizado?: boolean
  correccionesFecha?: CorreccionFechaPago[]
}

export interface Pedido {
  id: string
  numero: number
  /** #353: la oficina marcó que el repartidor recoge el botellón donde el cliente. */
  recogerBotellon?: boolean
  clienteId: string
  negocioId?: string | null
  nombreCli: string
  apellidoCli?: string | null
  telefonoCli: string
  zonaCli: string
  barrioCli: string
  /** #836 F3: grupo de barrio de la fila; solo en la consulta con `agrupar=barrio`. */
  grupoBarrio?: { clave: string; etiqueta: string }
  /** #915: pedido de un día anterior al de la consulta, integrado a la lista agrupada (tag «Día anterior»). */
  diaAnterior?: boolean
  /** Día de corte para antigüedad, no necesariamente el reloj de hoy. */
  diaReferenciaConsulta?: string
  /** #929: riesgo evaluado por el servidor para la lista, los banners y el filtro. */
  riesgoOperativo?: RiesgoOperativo | null
  /** #927: consulta operativa del día con pedidos actuales y anteriores (solo presentación). */
  actividadOperativa?: boolean
  /** Hechos físicos del día consultado; null = existe hecho sin desglose verificable. */
  entregaEnPeriodo?: { unidades: number | null; porConciliar?: boolean }
  /** #836 F2: horario semanal del negocio (solo si está configurado), para avisar «cierra ese día». */
  negocioHorarios?: Array<{ diaSemana: number; desde: string; hasta: string }>
  /** Ubicación propia del pedido (destino de la entrega); `lat`/`lng` son las efectivas. */
  ubicacionEntregaUrl?: string | null
  entregaLat?: number | null
  entregaLng?: number | null
  tipo: string
  canal: string
  estado: string
  origen: string
  estadoEntrega: string
  estadoPago: string
  // ADR-PAGO-REPORTADO-CONFIRMADO-001 §5 — señales ortogonales a estadoPago.
  pagoReportadoPendiente?: boolean
  pagoDiscrepante?: boolean
  embarqueId?: string
  /** TEMPORAL-SIN-EMBARQUE(#472): repartidor responsable de la entrega de oficina. */
  entregadoPorId?: string | null
  /** P2-3 (#453): número del día y repartidor del embarque, para la fila de la lista. */
  embarqueNumeroDia?: number | null
  embarqueRepartidor?: string | null
  items: PedidoItem[]
  // Legacy fields (still present during transition)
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
  precioPacaAgua: number
  precioPacaHielo: number
  precioBotellonFab: number
  precioBotellonDom: number
  precioBolsaAgua: number
  precioBolsaHielo: number
  totalPagado: number
  total: number
  exigible?: number
  /** #865 F3b: solo en `scope=fiados` para ADMIN/ASISTENTE: versión del pedido para trasladar e interruptor. */
  versionTraslado?: string | null
  trasladoDisponible?: boolean
  corteOperativo?: { fiado: number; pendiente: number; sinClasificar: number; exigible: number } | null
  saldo: number
  /** #932: deuda exigible actual de OTROS pedidos del mismo titular. */
  fiadosAnteriores?: ResumenFiadosAnteriores
  /** La lectura auxiliar falló: no equivale a ausencia de deuda. */
  fiadosConsultaError?: boolean
  fecha: string
  horaPreferida?: string | null
  obs?: string | null
  nombreNegocioCli?: string | null
  horaAperturaCli?: string | null
  // Coords efectivas del pedido (negocio gana, fallback cliente).
  // Las agregan API y SSR vía pickCoords; null si no hay fuente con coords.
  lat?: number | null
  lng?: number | null
  disputaAbierta?: boolean
  promesaPagoFecha?: string
  /** Fila optimista: pedido creado offline, aun encolado en requestQueue. */
  _pendingSync?: boolean
  /** offlineId de la request encolada — para reconciliar contra bambu:sync-item-done. */
  _pendingOfflineId?: string
  /** El sync intentó enviarlo y el server lo rechazó de forma permanente
   *  (ej. límite de fiado excedido) — no se reintentará más. */
  _pendingFailed?: boolean
  _pendingFailReason?: string
  // P1-1 PR B (#379) — extras que solo trae GET /api/pedidos/[id].
  direccionEntrega?: string | null
  fechaEntrega?: string | null
  /** #836 F2b: hora acordada HH:MM (Bogotá) del día prometido; solo ordena/agrupa. */
  entregaNoAntesDe?: string | null
  entregadoAt?: string | null
  creadoPor?: string | null
  createdAt?: string
  responsablesEntrega?: Array<{ id: string; nombre: string }>
  entregasSinDetalle?: boolean
  /** #614 F1: solo en `scope=fiados`. `null`/ausente = sin datos (ver `actoresError`). */
  actores?: import('@/lib/fiados-actores').ActoresFiado | null
  actoresError?: boolean
  entregaHoraVerificable?: boolean
  pagosDetalle?: PagoDetalle[]
  pagosAplicados?: ReturnType<typeof import('@/lib/factura-reaplicaciones-vista-865').proyectarVistaConciliada865>
  embarqueResumen?: {
    id: string
    numeroDia: number
    estado: string
    repartidor: string | null
    horaSalida?: string | null
  } | null
  entregaResumen?: { fecha: string | null; gpsLat: number | null; gpsLng: number | null; fotoUrl: string | null } | null
  pendienteN2?: { id: string; producto: string; remanente: number; estado: string } | null
  pedidosVinculados?: Array<{ id: string; numero: number; rol: 'demanda' | 'origen'; total: number; estadoEntrega: string }>
  casosAbiertos?: Array<{ id: string; alertaTipo: string; severidad: string; status: string }>
  recurrencia?: { id: string; cadaNDias: number; canal: string; activo: boolean; proximaFecha: string | null } | null
  factura?: {
    id: string
    numero: string
    estado: string
    abonos?: Array<{
      id: string
      numero: string
      monto: number
      metodoPago: string
      fecha: string
      pedidoId?: string
    }>
  }
}

export interface EmbarqueProducto {
  producto: string
  cargadas: number
}

export interface Embarque {
  id: string
  numero: number
  numeroDia: number
  trabajador: { nombre: string; capacidadKg?: number }
  estado: string
  ruta?: { nombre: string } | null
  totalPacas?: number
  horaSalida?: string | null
  tipoMoto?: string | null
  pedidos?: Array<{ id: string }>
  productos?: EmbarqueProducto[]
  _count?: { pedidos: number }
  capacidadInfo?: {
    nivel: string
    label: string
    color: string
    icon: string
    porcentaje: number
    total: number
    pesoKg: number
    capacidadKg: number
  }
}

export interface Cliente {
  id: string
  nombre: string
  telefono: string
  direccion?: string
  barrio?: string
  lat?: number | null
  lng?: number | null
  preciosEspeciales?: string
  limitePedidosFiados?: number | null
}

// G6 (ADR-PEDIDO-ORIGEN-CANAL-001): el filtro es "Canal" (PUNTO/DOMICILIO).
// `CANALES` vive en `@/lib/pedido-canal` (fuente única). `TIPOS` (ENVIO/PUNTO)
// se retira acá — la normalización legacy vive en `normalizeCanalFilter`.
export const ORIGENES = ['PEDIDO', 'VENTA_RAPIDA', 'VENTA_LIBRE', 'RECURRENTE']
export const ESTADOS_ENTREGA = ['PENDIENTE', 'EN_RUTA', 'ENTREGADO', 'NO_ENTREGADO', 'CANCELADO', 'ANULADO']
export const ESTADOS_PAGO = ['PENDIENTE', 'PARCIAL', 'PAGADO', 'ANTICIPADO', 'VENCIDO', 'ANULADO']
