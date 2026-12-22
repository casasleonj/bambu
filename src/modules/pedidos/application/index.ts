/**
 * Pedidos Application Composition Root.
 *
 * Wires domain, infrastructure, and application layers together.
 * Manual dependency injection (no framework).
 */

import { PrismaPedidoRepository } from '../infrastructure/repositories/PrismaPedidoRepository'
import { PrismaFacturaRepository } from '../infrastructure/repositories/PrismaFacturaRepository'
import { PrismaPagoRepository } from '../infrastructure/repositories/PrismaPagoRepository'
import { PrismaClienteRepository } from '../infrastructure/repositories/PrismaClienteRepository'
import { PrismaPricingAdapter } from '../infrastructure/repositories/PrismaPricingAdapter'
import { PrismaNotaCreditoRepository } from '../infrastructure/repositories/PrismaNotaCreditoRepository'
import { PrismaTransactionManager } from '../infrastructure/transactions/PrismaTransactionManager'
import { CrearPedidoUseCase } from './use-cases/CrearPedidoUseCase'
import { ListarPedidosUseCase } from './use-cases/ListarPedidosUseCase'
import { EntregarPedidoUseCase } from './use-cases/EntregarPedidoUseCase'
import { AnularPedidoUseCase } from './use-cases/AnularPedidoUseCase'
import { CancelarPedidoUseCase } from './use-cases/CancelarPedidoUseCase'
import { ActualizarPedidoUseCase } from './use-cases/ActualizarPedidoUseCase'
import { CorregirCanalPedidoUseCase } from './use-cases/CorregirCanalPedidoUseCase'
import { GetFiadoStatusUseCase, ClienteNotFoundError } from './use-cases/GetFiadoStatusUseCase'
import { PreviewPedidoUseCase } from './use-cases/PreviewPedidoUseCase'
import { SolicitarExcepcionCreditoUseCase } from './use-cases/SolicitarExcepcionCreditoUseCase'
import { ResolverExcepcionCreditoUseCase } from './use-cases/ResolverExcepcionCreditoUseCase'
import { getPrecioMinimos } from '@/lib/pricing'
import { resolverCoordsDeLink } from '@/lib/geo/resolver-coords-de-link'
import { createPreviewCoordsResolver } from '@/lib/geo/preview-coords-resolver'
import { getConfigInt } from '@/lib/config'
import { buscarVentaRepetida, VENTA_REPETIDA_CONFIG_KEY, VENTA_REPETIDA_VENTANA_SEG_DEFAULT } from '@/lib/venta-repetida'
import { prepararCobroFiado } from '@/lib/fiados-cobro-server'
import { cobroCreacionFifoActivo } from '@/lib/cobro-entrega-fifo-flag'
import { nombresDeProductos } from '@/lib/productos-nombres'

const txManager = new PrismaTransactionManager()
const pedidoRepo = new PrismaPedidoRepository()
const facturaRepo = new PrismaFacturaRepository()
const pagoRepo = new PrismaPagoRepository()
const clienteRepo = new PrismaClienteRepository()
const pricingAdapter = new PrismaPricingAdapter()
const notaCreditoRepo = new PrismaNotaCreditoRepository()

// F1 (Autoridad de Crédito): se construye ANTES de crearPedidoUseCase
// porque ahora es una dependencia suya — misma instancia que consume
// previewPedidoUseCase más abajo.
export const getFiadoStatusUseCase = new GetFiadoStatusUseCase(pedidoRepo, clienteRepo)

export const crearPedidoUseCase = new CrearPedidoUseCase(
  pedidoRepo,
  facturaRepo,
  pagoRepo,
  clienteRepo,
  pricingAdapter,
  txManager,
  resolverCoordsDeLink,
  getFiadoStatusUseCase,
)

export const listarPedidosUseCase = new ListarPedidosUseCase(pedidoRepo)

export const entregarPedidoUseCase = new EntregarPedidoUseCase(
  pedidoRepo,
  facturaRepo,
  pagoRepo,
  txManager,
)

export const anularPedidoUseCase = new AnularPedidoUseCase(
  pedidoRepo,
  facturaRepo,
  notaCreditoRepo,
  txManager,
)

export const cancelarPedidoUseCase = new CancelarPedidoUseCase(
  pedidoRepo,
  facturaRepo,
  notaCreditoRepo,
  txManager,
)

export const actualizarPedidoUseCase = new ActualizarPedidoUseCase(
  pedidoRepo,
  facturaRepo,
  clienteRepo,
  pricingAdapter,
  txManager,
  resolverCoordsDeLink,
)

// TEMPORAL-SIN-EMBARQUE(#472): corrección de canal por el ADMIN (se retira con la función).
export const corregirCanalPedidoUseCase = new CorregirCanalPedidoUseCase(
  pedidoRepo,
  facturaRepo,
  clienteRepo,
  pricingAdapter,
  txManager,
  resolverCoordsDeLink,
)

export const previewPedidoUseCase = new PreviewPedidoUseCase({
  pricingPort: pricingAdapter,
  clienteRepo,
  pedidoRepo,
  getFiadoStatusUseCase,
  getPrecioMinimos,
  resolverCoordsDeLink,
  resolverLinkPreview: createPreviewCoordsResolver(resolverCoordsDeLink),
  // #408: la ventana (segundos) es editable en Configuración; 0 apaga el aviso.
  buscarVentaRepetida: async (q) => {
    const ventanaSeg = await getConfigInt(VENTA_REPETIDA_CONFIG_KEY, VENTA_REPETIDA_VENTANA_SEG_DEFAULT)
    return buscarVentaRepetida({ ...q, ventanaSeg })
  },
  // #1243: mismas deudas que lee el servidor al guardar (exigibles, orden fecha y número).
  leerFiadosReparto: async (clienteId, negocioId) => {
    if (!cobroCreacionFifoActivo()) return null
    // #1039: solo las deudas del negocio del pedido nuevo (o las sin negocio).
    const prep = await prepararCobroFiado(clienteId, undefined, undefined, { negocioId: negocioId ?? null })
    return prep ? { deudas: prep.pedidos, version: prep.version, grupoNombre: prep.grupo?.nombre ?? null } : null
  },
  nombresProductos: nombresDeProductos,
})

// F2 (Excepciones de Crédito): ambas reutilizan la MISMA autoridad de F1
// (revalidación/snapshot), no reimplementan la consulta de crédito.
export const solicitarExcepcionCreditoUseCase = new SolicitarExcepcionCreditoUseCase(getFiadoStatusUseCase)
export const resolverExcepcionCreditoUseCase = new ResolverExcepcionCreditoUseCase(getFiadoStatusUseCase)

export { PedidoDTOMapper } from './dto/PedidoDTOMapper'
export type * from './dto'
export { ClienteNotFoundError }
