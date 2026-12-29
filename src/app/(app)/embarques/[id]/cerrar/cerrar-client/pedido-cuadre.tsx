import type { Pedido, PagoItem, CuadrePedido, EmbarqueAbierto } from './types'
import { PedidoCuadreV2 } from './pedido-cuadre-v2'

interface PedidoCuadreProps {
  pedido: Pedido
  cuadre: CuadrePedido
  embarquesAbiertos: EmbarqueAbierto[]
  isAdmin: boolean
  enlacesPermitidos?: boolean
  repartoVerificado?: boolean
  onEditarPrecio?: (producto:string)=>void
  editorPrecio?: { producto: string; render: (celdas: import('@/components/correccion-precio/correccion-precio-panel').CeldasPrecioInline) => import('react').ReactNode }
  editorAdicional?: import('react').ReactNode
  onPedirMas?: (producto: string) => void
  productosAdicionales?: readonly string[]
  deudas?: import('@/lib/cobro-entrega').DeudasRuta | null
  recibidoEnRuta?: import('@/lib/cierre-recibido-ruta').RecibidoEnRuta | null
  repartidor?: string
  embarqueNumero?: number
  onUpdateCuadre: (pedidoId: string, updates: Partial<CuadrePedido>) => void
  onUpdateProductoEntregado: (pedidoId: string, field: keyof CuadrePedido['productosEntregados'], value: number) => void
  onUpdatePrecioReal: (pedidoId: string, field: keyof CuadrePedido['preciosReales'], value: number) => void
  onAgregarPago: (pedidoId: string) => void
  onEliminarPago: (pedidoId: string, index: number) => void
  onUpdatePago: (pedidoId: string, index: number, field: keyof PagoItem, value: string | number) => void
}

/** Legacy flag keeps its validation and payload. Presentation is shared. */
export function PedidoCuadre(props: PedidoCuadreProps) {
  return <PedidoCuadreV2 {...props} legacy />
}
