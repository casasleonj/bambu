import type { IdentidadComercialFactura } from '@/lib/factura-identidad-comercial'
import type { proyectarVistaConciliada865 } from '@/lib/factura-reaplicaciones-vista-865'
import type { HistorialPagos } from '@/lib/factura-historial-pagos'

export interface Factura {
  identidadComercial?: IdentidadComercialFactura
  id: string
  numero: string
  fecha: string
  total: number
  saldo: number
  estado: string
  pedidoId: string
  subtotal?: number
  montoPagado?: number
  empresaNombre?: string
  empresaNit?: string
  empresaDireccion?: string
  empresaTelefono?: string
  empresaEmail?: string
  cliente?: {
    id: string
    nombre: string
    apellido?: string
    telefono: string
    direccion?: string
    barrio?: string
  }
  pedido?: {
    id: string
    numero: number
    estadoEntrega?: string
    items?: PedidoItem[]
    pagos?: Pago[]
  }
  abonos?: Abono[]
  /** #796: historial armado desde los pagos (viene aparte en la respuesta de la API). */
  conciliacionVista?: ReturnType<typeof proyectarVistaConciliada865>
  historialPagos?: HistorialPagos | null
  historialPagosError?: boolean
  /** Lo decide el servidor: solo ADMIN y CONTADOR pueden imprimir el historial interno. */
  puedeVerHistorialInterno?: boolean
  notasCredito?: NotaCredito[]
  createdBy?: {
    username: string
  }
}

export interface PedidoItem {
  id: string
  producto: string
  cantPedido: number
  cantEntrega: number
  cantRegaloPedido?: number
  cantRegaloEntrega?: number
  precio: number
  subtotal: number
}

export interface Pago {
  id: string
  metodo: string
  monto: number
  createdAt: string
}

export interface Abono {
  id: string
  numero: string
  monto: number
  metodoPago: string
  fecha: string
  pedidoId?: string
}

export interface NotaCredito {
  id: string
  numero: string
  monto: number
  motivo: string
  fecha: string
}

export interface EmpresaConfig {
  nombre: string
  nit: string
  direccion: string
  telefono: string
  email: string
}
