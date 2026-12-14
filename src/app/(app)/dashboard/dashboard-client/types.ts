import type { InventarioTablero } from '@/lib/inventario-tablero'
import type { CobrosPeriodo } from '@/lib/cobros-periodo'
export interface VentaPorPrecio {
  producto: string
  canal: 'PUNTO' | 'DOMICILIO'
  precio: number
  cantidad: number
  cantidadRegalo?: number
  subtotal: number
}

export interface FranjaHoraria {
  label: string
  range: [number, number]
  count: number
}

export interface DashboardData {
  cobros?: CobrosPeriodo | null
  consultadoAt?: string | null
  pedidosHoy: number
  ventas: number
  fiadosHoy: number
  fiadosTotal: number
  clientesConFiado: number | bigint
  pedidosPendientes: number
  pedidosEntregados: number
  baseDia: number
  totalGastos: number
  ventasAyer: number
  ventasTrend: number
  pedidosTrend: number
  franjas: FranjaHoraria[]
  maxFranja: number
  ventasPorPrecio: VentaPorPrecio[]
  ventasAdvertencia?: { sinPrecio: number; aproximados: number; ayerSinPrecio: number; ayerAproximados: number }
  aguaVendida: number
  hieloVendido: number
  botellonVendido: number
  prodAguaHoy: number
  prodHieloHoy: number
  prodPiezasHoy: number
  prodPerdidasHoy: number
  prodEficienciaHoy: number
  prodPiezasAyer: number
  prodEficienciaAyer: number
  prodPiezasTrend: number
  prodEficienciaTrend: number
  stockAgua: number
  stockHielo: number
  /** #756: inventario de la tarjeta (incluye botellones llenos). null = la lectura falló. */
  inventario?: InventarioTablero | null
  embarquesAbiertos: number
  stockAlertas: Array<{
    id: string
    nombre: string
    stock: unknown
    unidad: string
  }>
  fechaHoy: string
  alertasRiesgo: {
    disputasAbiertas: number
    clientesBloqueados: number
    clientesConflictivos: number
    promesasProximasVencer: number
    clientesNoVerificados: number
    pedidosAtrasadosSinAsignar: number
    pedidosHoyEnRiesgo: number
  }
  casosActivos: {
    total: number
    criticos: number
    sinResolver48h: number
  }
}
