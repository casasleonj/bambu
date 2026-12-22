import type { MostrarNegocio, UbicacionMapsFilter } from '@/lib/cliente-filters'

export interface ContactoAlternativo {
  nombre: string
  telefono: string
  relacion?: string
}

export interface Cliente {
  id: string
  clienteId: string
  nombre: string
  apellido?: string
  telefono: string
  fuente?: string
  barrio?: string
  /** F1-BARRIO-CANONICO: null/undefined = registro legacy sin vincular. */
  barrioId?: string | null
  linkUbicacion?: string
  direccion?: string
  referencia?: string | null
  contactos?: ContactoAlternativo[]
  /** Bloque 1: lat/lng calculadas (link / GPS / Negocio). Decimal serializado -> string. */
  lat?: number | string | null
  lng?: number | string | null
  geocodeOrigen?: string | null
  geocodeAt?: string | null
  frecuencia: string
  cadaNDias?: number
  proxEntrega?: string
  preciosEspeciales?: string
  notas?: string
  ultEntrega?: string
  activo: boolean
  verificado?: boolean
  bloqueado?: boolean
  reclamaciones?: number
  limitePedidosFiados?: number
  creadoPorRol?: string
  updatedAt?: string
  createdAt?: string
  saldoPendiente?: number
  /** #696: saldo a favor del cliente (Decimal serializado: número o texto). 0/ausente = no tiene. */
  saldoFavor?: number | string | null
  /** Fila optimista: creado offline, aun encolado en requestQueue esperando sync. */
  _pendingBody?: Record<string, unknown>
  _syncError?: string
  _pendingSync?: boolean
  /** offlineId de la request encolada — usado para reconciliar contra bambu:sync-item-done. */
  _pendingOfflineId?: string
  _count?: { pedidos: number }
  pedidos?: Pedido[]
  facturas?: Factura[]
  negocios?: Array<{
    id: string
    nombre: string
    tipoNegocio?: string | null
    direccion?: string | null
    barrio?: string | null
    barrioId?: string | null
    referencia?: string | null
    linkUbicacion?: string | null
    horaApertura?: string | null
    clienteId?: string
    ruta?: { id: string; nombre: string } | null
    _count?: { pedidos: number }
  }>
  frecuenciaSugerida?: { dias: number; label: string } | null
  productosSugeridos?: Array<{ codigo: string; nombre: string; frecuencia: number; cantidadPromedio: number }>
  plantillaRecurrente?: {
    id: string
    activo: boolean
    cadaNDias: number
    horaPreferida: string | null
    productos: string
    ultimaGeneracion: string | null
    proxGeneracion: string | null
    tipo: string
    canal: string
    notas: string | null
  } | null
}

export interface PedidoItem {
  producto: string
  cantPedido: number
  cantEntrega: number
  precio: number
  subtotal: number
}

export interface Pedido {
  id: string
  numero: number
  total: number
  saldo: number
  totalPagado: number
  estado: string
  estadoEntrega: string
  estadoPago: string
  fecha: string
  // commit alertas: campos requeridos por PedidoBase (alertas-detector.ts).
  // clienteId es obligatorio; nombreCli/telefonoCli son opcionales en PedidoBase
  // pero la UI los muestra siempre (ver alertas-table.tsx L52, L280).
  clienteId: string
  nombreCli?: string
  telefonoCli?: string
  disputaAbierta?: boolean
  promesaPagoFecha?: string
  items?: PedidoItem[]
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
  pagos?: Array<{ metodo: string; monto: number }>
  factura?: {
    id: string
    numero: string
    abonos?: Array<{ monto: number; metodoPago: string; fecha: string; pedidoId?: string }>
  }
}

export interface Factura {
  id: string
  numero: string
  total: number
  saldo: number
  montoPagado: number
  estado: string
  fecha: string
  abonos?: Array<{ monto: number; metodoPago: string; fecha: string; pedidoId?: string }>
}

export type Canal = 'DOMICILIO' | 'PUNTO'

export const PRODUCTOS_PRECIO = [
  { codigo: 'PACA_AGUA', nombre: 'Paca Agua', unidad: 'paca' },
  { codigo: 'PACA_HIELO', nombre: 'Paca Hielo', unidad: 'paca' },
  { codigo: 'BOTELLON', nombre: 'Botellón 20LT', unidad: 'und' },
  { codigo: 'BOLSA_AGUA', nombre: 'Bolsa Agua', unidad: 'bolsa' },
  { codigo: 'BOLSA_HIELO', nombre: 'Bolsa Hielo', unidad: 'bolsa' },
] as const

export const PRODUCTO_NOMBRES: Record<string, string> = {
  cPacaAguaPed: 'Paca Agua',
  cPacaHieloPed: 'Paca Hielo',
  cBotellonFabPed: 'Botellón Fábrica',
  cBotellonDomPed: 'Botellón Domicilio',
  cBolsaAguaPed: 'Bolsa Agua',
  cBolsaHieloPed: 'Bolsa Hielo',
}

export type FiltroRiesgo = 'bloqueado' | 'reclamaciones' | 'noVerificado' | null

export type { MostrarNegocio, UbicacionMapsFilter } from '@/lib/cliente-filters'

export interface FiltrosActivos {
  mostrarNegocio: MostrarNegocio
  ubicacionMaps: UbicacionMapsFilter
}

export interface ClientesClientProps {
  initialClientes: Cliente[]
  initialTotal?: number
  initialTotalPages?: number
  initialPage?: number
  initialPageSize?: number
  initialSearch?: string
  initialLimiteFiados?: number
  openClienteId?: string
  filtroActivo?: FiltroRiesgo
  filtrosActivos: FiltrosActivos
}

export interface FormData {
  nombre: string
  apellido: string
  telefono: string
  fuente: string
  barrio: string
  /** F1-BARRIO-CANONICO: seteado por BarrioSelect al vincular/crear un Barrio canónico. */
  barrioId?: string
  direccion: string
  linkUbicacion: string
  contactos: ContactoAlternativo[]
  preciosEspeciales: string
  notas: string
  limitePedidosFiados?: number
  referencia?: string
}

export type TimelineEventType =
  | 'PEDIDO'
  | 'PAGO'
  | 'FACTURA'
  | 'ABONO'
  | 'CORRECCION_ABONO'
  | 'CASO'
  | 'NOTA_CREDITO'
  | 'AUDITORIA'
  | 'EMBARQUE'
  | 'SALDO_FAVOR'

export type TimelineFilter = 'TODOS' | TimelineEventType

export interface TimelineEvent {
  id: string
  tipo: TimelineEventType
  fecha: string
  titulo: string
  descripcion?: string
  monto?: number
  estado?: string
  metodo?: string
  numero?: string | number
  link?: string
  metadata?: Record<string, unknown>
}

export interface ProductoFavorito {
  nombre: string
  cantidadTotal: number
  totalVendido: number
}

export interface EvolucionMensual {
  mes: string
  total: number
  pedidos: number
}

export interface MetodoPagoStats {
  metodo: string
  count: number
  total: number
}

export interface ClienteStats {
  totalComprado: number
  totalPagado: number
  totalFiado: number
  cantidadPedidos: number
  cantidadPedidosUltimos30: number
  cantidadPedidosUltimos90: number
  promedioPorPedido: number
  frecuenciaRealDias: number | null
  productosFavoritos: ProductoFavorito[]
  evolucionMensual: EvolucionMensual[]
  metodosPago: MetodoPagoStats[]
  diasPromedioPago: number | null
}
