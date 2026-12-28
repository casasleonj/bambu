import { validarBonoManualCreacion } from '@/lib/bono-saldo-favor'
import { validarRecogidaBotellon } from '../../domain/services/recogida-botellon'
import { PRODUCTO_CON_RECOGIDA } from '../../domain/services/pricing-algorithm.service'
import { validarIdentidadNuevaDemanda, PEDIDO_ORIGEN_IDENTIDAD_INVALIDA } from '../services/nueva-demanda-identidad'
import { TelefonoClienteOcupadoError } from '@/lib/clientes-telefono'
/**
 * PreviewPedidoUseCase — prepara una creación de Pedido SIN persistir ni
 * mutar nada. Compone servicios y repos de LECTURA existentes. Nunca escribe,
 * nunca toma lock, nunca abre transacción, nunca crea/modifica un Cliente.
 * El commit real (POST /api/pedidos) revalida y recalcula todo.
 *
 * Contrato normativo: docs/pedidos/02-api-contract-pedidos.md.
 * Plan: docs/pedidos/fase4-preview-endpoint-plan.md.
 */

import type { IPricingPort } from '../../domain/repositories/IPricingPort'
import type { IClienteRepository, ClienteBasico } from '../../domain/repositories/IClienteRepository'
import type { IPedidoRepository } from '../../domain/repositories/IPedidoRepository'
import type { GetFiadoStatusUseCase } from './GetFiadoStatusUseCase'
import type { PreviewPedidoInput, PreviewPedidoResult, PreviewCalculationItem } from '../dto'
import { repartirCobroEntrega, type DeudaFiado } from '@/lib/fiados-cobro'
import type { ProductCode } from '@/shared/domain'
import { PedidoId } from '../../domain/value-objects/PedidoId'
import { normalizarPagos, calcularSaldo, calcularEstadoPago } from '../../domain/services/pagos-calculator.service'
import { CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'
import {
  destinoEfectivoCambia,
  estadoEntregaAlCrear,
  requiereEntregaSuficiente,
  ubicacionEntregaValida,
} from '../../domain/services/entrega-politica.service'
import { pickDireccionTexto } from '@/lib/geo/pedido-direccion'
import { guardadasPorProducto, lineaSinCambio, precioGuardadoVigente } from '@/lib/pedido-edicion-items'
import { calcularAlertasCliente } from '@/lib/alertas-detector'
import { draftToPedidoBase, pedidoEntityToPedidoBase } from './pedido-to-pedido-base'
import { resolverEntrega } from '../../domain/services/entrega-suficiencia.service'
import type { PreviewLinkResolver } from '@/lib/geo/preview-coords-resolver'
import type { PedidoItem, RegaloPedidoItem } from '../../domain/entities/PedidoItem'
import { RegaloPedidoError, resolverRegaloPedido } from '../services/regalo-pedido.service'
import { CODIGO_PRECIO_NO_RESUELTO, mensajePrecioNoResuelto, productosSinPrecio } from '../../domain/services/precio-no-resuelto.service'
import { importeLinea } from '@/shared/domain/unit-price'
import type { ItemPedidoResuelto } from '../../domain/types'

export class ClienteNotFoundError extends Error {
  constructor(id: string) { super(`CLIENTE_NOT_FOUND: ${id}`); this.name = 'ClienteNotFoundError' }
}
export class PedidoOrigenNotFoundError extends Error {
  constructor(id: string) { super(`PEDIDO_ORIGEN_NOT_FOUND: ${id}`); this.name = 'PedidoOrigenNotFoundError' }
}
export class PedidoNotFoundError extends Error {
  constructor(id: string) { super(`PEDIDO_NOT_FOUND: ${id}`); this.name = 'PedidoNotFoundError' }
}

export interface PreviewPedidoDeps {
  pricingPort: IPricingPort
  clienteRepo: IClienteRepository
  pedidoRepo: IPedidoRepository
  getFiadoStatusUseCase: GetFiadoStatusUseCase
  getPrecioMinimos: () => Promise<Array<{ producto: string; cantMin: number; cantMax: number | null; precioMinimo: number | null }>>
  /** `linkUbicacion → coords` server-only (best-effort). Solo se llama si no hay coords almacenadas. */
  resolverCoordsDeLink: (link: string | null | undefined) => Promise<{ lat: number; lng: number } | null>
  /** Optimización exclusiva de preview; sin scope usa el resolvedor fresco. */
  resolverLinkPreview?: PreviewLinkResolver
  /**
   * #408: busca una venta igual (cliente, productos, total) registrada hace pocos segundos. Opcional para no
   * romper fixtures parciales; sin él, el preview simplemente no avisa.
   */
  buscarVentaRepetida?: (q: { clienteId: string; items: Array<{ producto: string; cantidad: number }>; total: number; offlineId?: string }) => Promise<{ id: string; numero: number; haceSegundos: number } | null>
  /**
   * #1243: deudas exigibles del cliente en el orden del reparto (las mismas que lee el servidor al guardar).
   * `null` si la función está apagada o el cliente no existe. Opcional: sin él, el preview no muestra el reparto.
   */
  leerFiadosReparto?: (clienteId: string, negocioId: string | null) => Promise<{ deudas: DeudaFiado[]; version: string; grupoNombre?: string | null } | null>
  /** #1245: nombre visible de cada producto para el aviso «no tiene precio». Sin él se usa el código. */
  nombresProductos?: (codigos: string[]) => Promise<Record<string, string>>
}

/** #1245: la misma regla de «línea sin cambio» que usan el formulario y `ActualizarPedidoUseCase`. */
function lineaEdicionSinCambio(previo: PedidoItem | undefined, cantidad: number, precioManual: number | undefined): boolean {
  return lineaSinCambio(
    previo ? { cantidad: previo.cantPedido, precio: previo.precio.toDecimal(), precioOrigen: previo.precioOrigen } : undefined,
    { cantidad, precioManual },
  )
}

function esOrigenPrecioGuardado(valor: string): valor is ItemPedidoResuelto['origen'] {
  return valor === 'manual' || valor === 'cliente' || valor === 'volumen' || valor === 'base'
}

/** Id sintético de un cliente nuevo que aún no existe (solo vive en el preview, nunca se persiste). */
const CLIENTE_NUEVO_PREVIEW_ID = '__cliente_nuevo__'

const ESTADOS_ENTREGA_VALIDOS = ['PENDIENTE', 'EN_RUTA', 'ENTREGADO', 'NO_ENTREGADO']

export class PreviewPedidoUseCase {
  constructor(private deps: PreviewPedidoDeps) {}

  async execute(input: PreviewPedidoInput): Promise<PreviewPedidoResult> {
    const canal = input.canal ?? 'DOMICILIO'
    const origen = input.origen ?? 'PEDIDO'
    const esEdicion = Boolean(input.pedidoId)
    if (!esEdicion) validarBonoManualCreacion(input.pagos)

    // #759: un teléfono ocupado requiere seleccionar explícitamente la
    // ficha existente. El preview no atribuye identidad por coincidencia.
    let clienteId = input.clienteId
    let cliente: ClienteBasico | null = null
    let esClienteNuevo = false
    if (!clienteId && input.clienteNuevo) {
      const existente = await this.deps.clienteRepo.findByTelefono(input.clienteNuevo.telefono)
      if (existente) throw new TelefonoClienteOcupadoError()
      {
        esClienteNuevo = true
        clienteId = CLIENTE_NUEVO_PREVIEW_ID
        cliente = {
          id: CLIENTE_NUEVO_PREVIEW_ID,
          nombre: input.clienteNuevo.nombre,
          apellido: input.clienteNuevo.apellido,
          telefono: input.clienteNuevo.telefono,
          direccion: input.clienteNuevo.direccion,
          barrio: input.clienteNuevo.barrio,
          bloqueado: false,
          verificado: false,
          creadoPorRol: 'ASISTENTE',
          limitePedidosFiados: null,
          preciosEspeciales: null,
        }
      }
    }
    if (!clienteId) throw new ClienteNotFoundError('')
    const esAnonimo = clienteId === CANONICAL_CONSUMIDOR_FINAL_ID

    if (!cliente) {
      cliente = await this.deps.clienteRepo.findById(clienteId)
      if (!cliente) throw new ClienteNotFoundError(clienteId)
    }

    const negocio = input.negocioId
      ? await this.deps.clienteRepo.findNegocioById(input.negocioId)
      : null

    if (input.pedidoOrigenId) {
      const origenPedido = await this.deps.pedidoRepo.findById(PedidoId.from(input.pedidoOrigenId))
      if (!origenPedido) throw new PedidoOrigenNotFoundError(input.pedidoOrigenId)
      validarIdentidadNuevaDemanda(origenPedido, { ...input, canal })
      if (input.negocioId && !negocio) throw new Error(PEDIDO_ORIGEN_IDENTIDAD_INVALIDA)
    }

    // ── Modo edición: el PUT /api/pedidos/[id] es declarativo de items y
    // conserva los pagos existentes. `totalPagado` NO viene del body, y el
    // `estadoEntrega` no cambia (el PUT proyecta el estadoPago contra el
    // estadoEntrega actual, no contra 'PENDIENTE'). ──
    let totalPagadoBase = 0
    let estadoEntregaExistente: string | null = null
    let itemsExistentes: readonly PedidoItem[] = []
    // #353: marca de recogida que ya tiene el pedido (para ver si la edición la cambia).
    let recogerExistente = false
    // Destino propio del pedido existente (snapshot de texto + ubicación) — para
    // decidir, igual que ActualizarPedidoUseCase, si la edición CAMBIA el destino.
    let destinoExistente: { direccion: string | null; barrio: string | null; lat: number | null; lng: number | null } | null = null
    if (esEdicion) {
      const existente = await this.deps.pedidoRepo.findById(PedidoId.from(input.pedidoId as string))
      if (!existente) throw new PedidoNotFoundError(input.pedidoId as string)
      totalPagadoBase = existente.totalPagado.toDecimal()
      estadoEntregaExistente = existente.estadoEntrega.get()
      itemsExistentes = existente.items ?? []
      recogerExistente = existente.recogerBotellon
      destinoExistente = {
        direccion: existente.direccionEntrega ?? null,
        barrio: existente.barrioEntrega ?? null,
        lat: existente.entregaLat ?? null,
        lng: existente.entregaLng ?? null,
      }
    }

    const regalos = new Map<string, RegaloPedidoItem | undefined>()
    let errorRegalo: RegaloPedidoError | undefined
    try {
      if (itemsExistentes.some(i => i.cantRegaloPedido > 0 && !input.items.some(s => s.producto === i.producto && s.cantidad > 0))) {
        throw new RegaloPedidoError('REGALO_DESGLOSE_REQUERIDO')
      }
      for (const i of input.items) {
        regalos.set(i.producto, resolverRegaloPedido(i, { id: input.actorId, rol: input.actorRol },
          itemsExistentes.find(previo => previo.producto === i.producto)?.regalo))
      }
    } catch (error) {
      if (!(error instanceof RegaloPedidoError)) throw error
      errorRegalo = error
    }

    // ── Pricing (mismo port que CrearPedidoUseCase) ──
    const activeCodes = [...new Set(input.items.map(i => i.producto))] as ProductCode[]
    const pricingData = await this.deps.pricingPort.loadPricingContext(esClienteNuevo ? CANONICAL_CONSUMIDOR_FINAL_ID : clienteId, input.negocioId ?? null, activeCodes)
    validarRecogidaBotellon({
      recogerBotellon: input.recogerBotellon,
      canal,
      items: input.items,
      precioRecogida: pricingData.productosByCode[PRODUCTO_CON_RECOGIDA]?.precioRecogidaDomicilio,
    })
    const resueltosHoy = await this.deps.pricingPort.resolverPrecios(
      input.items.map(i => ({ codigo: i.producto as ProductCode, cantidad: i.cantidad, precioManual: i.precioManual })),
      canal,
      pricingData,
      // Al editar sin mandar la marca, una línea que cambia conserva la del pedido (igual que al guardar).
      { recogerBotellon: (input.recogerBotellon ?? recogerExistente) === true },
    )
    // #1252: al editar, una línea sin cambio se guarda con el precio que ya tiene el pedido
    // (`ActualizarPedidoUseCase`, misma regla `lineaSinCambio`). La vista previa proyecta eso mismo;
    // solo las líneas nuevas o cambiadas llevan el precio de hoy.
    const guardadas = guardadasPorProducto(itemsExistentes.map(i => ({
      producto: i.producto as string, cantidad: i.cantPedido, precio: i.precio.toDecimal(), precioOrigen: i.precioOrigen,
    })))
    // #353: marcar o quitar la recogida recalcula el botellón al guardar aunque la línea no cambie.
    const recogidaCambia = esEdicion && input.recogerBotellon !== undefined && input.recogerBotellon !== recogerExistente
    const resueltos = !esEdicion ? resueltosHoy : resueltosHoy.map(r => {
      const g = precioGuardadoVigente(guardadas.get(r.producto), {
        cantidad: r.cantidad,
        precioManual: input.items.find(i => i.producto === r.producto)?.precioManual,
      }, { recogidaCambia })
      if (!g || !esOrigenPrecioGuardado(g.precioOrigen)) return r
      return { ...r, precio: g.precio, origen: g.precioOrigen, subtotal: importeLinea(g.precio, r.cantidad) }
    })

    const items: PreviewCalculationItem[] = resueltos.map(r => ({
      producto: r.producto,
      cantidad: r.cantidad,
      precioUnitario: r.precio, // ya incluye recargo domicilio si aplica
      subtotal: r.subtotal, // = r.precio × r.cantidad
      precioOrigen: r.origen,
      ...(regalos.get(r.producto)?.cantidad ? { cantidadRegalo: regalos.get(r.producto)!.cantidad } : {}),
    }))

    // ── Semántica de cálculo (contrato) ──
    const total = items.reduce((s, i) => s + Math.round(i.subtotal * 100), 0) / 100
    const recargoDomicilio = canal === 'DOMICILIO'
      ? resueltos.reduce((acc, r) => {
          // Solo el precio base lleva recargo; manual, especial y volumen son finales (#493).
          const cfg = pricingData.productosByCode[r.producto]
          return acc + (r.origen === 'base' && cfg?.aplicaDomicilio ? cfg.sobreCostoDomicilio * r.cantidad : 0)
        }, 0)
      : 0
    const subtotal = total - recargoDomicilio

    // ── Pagos ──
    // Creación: proyección virtual de `input.pagos` con las reglas existentes.
    // Edición: el PUT es declarativo de items y conserva los pagos → `totalPagado`
    // es el del pedido existente; el saldo a favor no cambia en este flujo.
    const { pagosAplicados, excedente } = normalizarPagos(
      (esEdicion ? [] : (input.pagos ?? [])).map(p => ({ metodo: p.metodo, monto: p.monto })),
      total,
    )
    const totalPagado = esEdicion ? totalPagadoBase : pagosAplicados.reduce((s, p) => s + p.monto, 0)
    // CONSUMIDOR_FINAL no acumula saldo a favor: el excedente es cambio
    // entregado (paridad con CrearPedidoUseCase, HUB_REVISION_INTEGRAL §11).
    const saldoFavorProyectado = esEdicion || esAnonimo ? 0 : excedente
    // Edición: el estadoEntrega no cambia — se proyecta el estadoPago contra el
    // actual (igual que ActualizarPedidoUseCase). Creación: PENDIENTE/ENTREGADO.
    // Creación: MISMA función que CrearPedidoUseCase (respeta el origen: antes el
    // preview ignoraba `origen` y proyectaba distinto al commit).
    const estadoEntregaProyectado = (esEdicion && estadoEntregaExistente
      ? estadoEntregaExistente
      : estadoEntregaAlCrear({ origen, canal: input.canal, entregado: input.entregado })
    ) as PreviewPedidoResult['calculation']['estadoEntregaProyectado']
    const saldoProyectado = calcularSaldo(total, totalPagado)
    const estadoPagoProyectado = calcularEstadoPago(total, totalPagado, estadoEntregaProyectado) as
      PreviewPedidoResult['calculation']['estadoPagoProyectado']

    const tienePrecioManual = resueltos.some(r => r.origen === 'manual')

    // ── Permissions + warnings ──
    const warnings: PreviewPedidoResult['warnings'] = []
    let canCreate = true
    if (errorRegalo) {
      canCreate = false
      warnings.push({ code: errorRegalo.code, field: 'items', message: errorRegalo.code === 'REGALO_REQUIERE_ADMIN'
        ? 'Un administrador debe autorizar las unidades de regalo.'
        : 'Revisa el desglose y el motivo del regalo. No se guardará un regalo sin evidencia válida.' })
    }
    let excepcionAplicada: PreviewPedidoResult['excepcionAplicada']
    let excepcionNoAplica: PreviewPedidoResult['excepcionNoAplica']
    let credito: PreviewPedidoResult['credito']

    // El límite de fiados es un guard de ALTA — editar un pedido existente no
    // crea un nuevo fiado, así que no aplica en modo edición. El bloqueo por
    // cliente.bloqueado sí se conserva en edición: es un chequeo local (el
    // dato ya está cargado), no requiere la autoridad de crédito.
    if (esEdicion) {
      if (!esAnonimo && cliente.bloqueado && totalPagado < total) {
        canCreate = false
        warnings.push({ code: 'CLIENTE_BLOQUEADO', message: 'Cliente bloqueado por deuda vencida. Pague primero.' })
      }
    } else if (esAnonimo) {
      // P0 (HUB_REVISION_INTEGRAL §1/§5): saldo pendiente exige deudor
      // identificado — misma regla que CrearPedidoUseCase (DEUDOR_REQUERIDO).
      if (totalPagado < total) {
        canCreate = false
        warnings.push({
          code: 'DEUDOR_REQUERIDO',
          message: 'Falta registrar el pago. Para dejar saldo pendiente, identifica al cliente que queda debiendo.',
          field: 'pagos',
        })
      }
    } else if (!esClienteNuevo) {
      // (cliente nuevo: sin fiados abiertos; el commit revalida con la autoridad)
      // F1 (Autoridad de Crédito): misma autoridad que usan CrearPedidoUseCase
      // y venta-libre — mismo guard `totalPagado < total` ya vigente, ahora
      // evaluado DENTRO de GetFiadoStatusUseCase en vez de acá. `errorDeuda`
      // es la única fuente de la decisión; `cliente.bloqueado` solo elige
      // qué código de warning mostrar (bloqueado vs límite), no decide nada.
      const fiado = await this.deps.getFiadoStatusUseCase.execute({
        clienteId,
        operacion: { total, totalPagado },
        excepcionId: input.excepcionId,
      })
      if (fiado.errorDeuda) {
        canCreate = false
        warnings.push({
          code: cliente.bloqueado ? 'CLIENTE_BLOQUEADO' : 'FIADO_SOBRE_LIMITE',
          message: fiado.errorDeuda,
        })
      } else if (fiado.excepcionAplicada) {
        // F2: no se reinterpreta — se repropaga tal cual lo resolvió la autoridad.
        excepcionAplicada = fiado.excepcionAplicada
      }
      if (fiado.excepcionNoAplica) {
        excepcionNoAplica = fiado.excepcionNoAplica
        warnings.push({
          code: 'EXCEPCION_NO_APLICA',
          message: fiado.excepcionNoAplica.motivo === 'VENCIDA'
            ? 'La excepción autorizada ya venció (vale solo el día en que se autorizó). Pide una nueva.'
            : `La excepción autorizada cubre un saldo de hasta $${Math.round(fiado.excepcionNoAplica.saldoAutorizado).toLocaleString('es-CO')}; esta venta deja más. Pide una nueva.`,
        })
      }
      // P0-3 (#357): números de la Autoridad de Crédito para el panel del Hub.
      credito = {
        limite: fiado.limite,
        abiertos: fiado.count,
        saldoAbierto: fiado.outstandingAmount,
        saldoOperacion: fiado.operationOutstanding ?? 0,
        abiertosDespues: fiado.projectedOpenCount ?? fiado.count,
        saldoDespues: fiado.projectedOutstandingAmount ?? fiado.outstandingAmount,
        bloqueado: Boolean(fiado.errorDeuda),
        causa: fiado.errorDeuda ? (cliente.bloqueado ? 'CLIENTE_BLOQUEADO' : 'LIMITE') : undefined,
      }
    }

    // ── Suficiencia de la información de entrega (autoridad única de dominio).
    // Si no hay coords almacenadas pero hay linkUbicacion → intentar resolverlo
    // server-side (best-effort) para pasar coords ya resueltas a `resolverEntrega`.
    const efectivoLink = (negocio?.linkUbicacion ?? cliente.linkUbicacion) || null
    const hayCoordsAlmacenadas =
      (negocio?.lat != null && negocio?.lng != null) || (cliente.lat != null && cliente.lng != null)
    const scope = input.actorId && (input.pedidoId || input.borradorId) && !esClienteNuevo
      ? JSON.stringify([input.actorId, input.pedidoId ? 'edicion' : 'creacion', input.pedidoId ?? input.borradorId, clienteId, negocio?.id ?? null, input.negocioId ?? null])
      : undefined
    const coordsDeLink =
      canal === 'DOMICILIO' && !hayCoordsAlmacenadas && efectivoLink
        ? await (this.deps.resolverLinkPreview
          ? this.deps.resolverLinkPreview(efectivoLink, scope)
          : this.deps.resolverCoordsDeLink(efectivoLink))
        : null

    // Ubicación propia del pedido (destino puntual). Creación: la del input.
    // Edición: la del pedido existente salvo que el input la toque (igual que
    // ActualizarPedidoUseCase).
    const tocaUbicacion = esEdicion
      ? input.entregaLat !== undefined || input.entregaLng !== undefined
      : input.entregaLat != null || input.entregaLng != null
    const quitaUbicacion = tocaUbicacion && input.entregaLat == null && input.entregaLng == null
    const ubicacionInput = tocaUbicacion && !quitaUbicacion
      ? ubicacionEntregaValida(input.entregaLat, input.entregaLng)
      : null
    if (tocaUbicacion && !quitaUbicacion && !ubicacionInput) {
      canCreate = false
      warnings.push({
        code: 'UBICACION_ENTREGA_INVALIDA',
        message: 'La ubicación del domicilio debe traer latitud y longitud válidas.',
        field: 'ubicacion',
      })
    } else if (ubicacionInput && canal !== 'DOMICILIO') {
      canCreate = false
      warnings.push({
        code: 'UBICACION_SOLO_DOMICILIO',
        message: 'La ubicación de destino solo aplica a pedidos a domicilio.',
        field: 'ubicacion',
      })
    }
    const coordsExistentes = destinoExistente && destinoExistente.lat != null && destinoExistente.lng != null
      ? { lat: destinoExistente.lat, lng: destinoExistente.lng }
      : null
    const pedidoCoords = !tocaUbicacion ? coordsExistentes : ubicacionInput

    const entrega = resolverEntrega({
      canal,
      pedidoCoords,
      overrideDireccion: input.direccionEntrega,
      overrideBarrio: input.barrioEntrega,
      cliente: {
        direccion: cliente.direccion, barrio: cliente.barrio, referencia: cliente.referencia,
        linkUbicacion: cliente.linkUbicacion, lat: cliente.lat, lng: cliente.lng, geocodeOrigen: cliente.geocodeOrigen,
      },
      negocio: negocio
        ? { direccion: negocio.direccion, barrio: negocio.barrio, referencia: negocio.referencia, linkUbicacion: negocio.linkUbicacion, lat: negocio.lat, lng: negocio.lng }
        : null,
      coordsDeLink,
    })

    // ¿Se exige la suficiencia? MISMA decisión que Crear/Actualizar (D3): hay
    // mercancía pendiente en un DOMICILIO — el carácter anónimo del cliente NO
    // es una excepción. En edición solo si CAMBIA el destino efectivo (D2).
    // #542: la venta en ruta ya se entregó en la calle; la dirección es opcional.
    const ventaEnRuta = input.ventaEnRuta === true && origen === 'VENTA_RAPIDA' && canal === 'DOMICILIO'
    let gateaSuficiencia = !ventaEnRuta && requiereEntregaSuficiente({ canal, estadoEntrega: estadoEntregaProyectado, origen })
    if (gateaSuficiencia && esEdicion && destinoExistente) {
      const actualTexto = pickDireccionTexto({ cliente, negocio })
      const dirActual = destinoExistente.direccion ?? actualTexto.direccion
      const barrioActual = destinoExistente.barrio ?? actualTexto.barrio
      gateaSuficiencia = destinoEfectivoCambia(
        { direccion: dirActual, barrio: barrioActual, lat: coordsExistentes?.lat ?? null, lng: coordsExistentes?.lng ?? null },
        {
          direccion: input.direccionEntrega !== undefined ? (input.direccionEntrega ?? '') : dirActual,
          barrio: input.barrioEntrega !== undefined ? (input.barrioEntrega ?? '') : barrioActual,
          lat: pedidoCoords?.lat ?? null,
          lng: pedidoCoords?.lng ?? null,
        },
      )
    }

    if (gateaSuficiencia && entrega.estado === 'INSUFICIENTE') {
      canCreate = false
      warnings.push({
        code: 'ENTREGA_INSUFICIENTE',
        message: origen === 'VENTA_RAPIDA'
          ? 'Falta la dirección de entrega: escríbela o agrega una ubicación.'
          : 'Necesitamos información para localizar el domicilio: una dirección escrita o una ubicación.',
        field: 'direccion',
      })
    } else if (gateaSuficiencia && entrega.estado === 'SUFICIENTE_COMPLEMENTARIA_FALTANTE') {
      warnings.push({
        code: 'ENTREGA_COMPLEMENTARIA',
        message: 'Puedes continuar. Agregar ' + entrega.faltaComplementario.join(' y ') + ' puede facilitar la entrega.',
      })
    }

    // #1245: misma regla que el guardado. Al editar solo cuentan las líneas que cambian: una línea
    // vieja intacta no se vuelve a cobrar con el precio de hoy, así que no bloquea.
    const sinPrecio = productosSinPrecio(resueltos
      .filter(r => !esEdicion || !lineaEdicionSinCambio(itemsExistentes.find(previo => previo.producto === r.producto), r.cantidad, input.items.find(i => i.producto === r.producto)?.precioManual))
      .map(r => ({ codigo: r.producto, cantidad: r.cantidad, precio: r.precio })))
    if (sinPrecio.length > 0) {
      canCreate = false
      const nombres = this.deps.nombresProductos ? await this.deps.nombresProductos(sinPrecio) : {}
      warnings.push({ code: CODIGO_PRECIO_NO_RESUELTO, field: 'items', message: mensajePrecioNoResuelto(sinPrecio, nombres, 'pedido') })
    }

    if (tienePrecioManual) {
      warnings.push({ code: 'PRECIO_MANUAL_APLICADO', message: 'Se aplicó un precio manual a uno o más productos.' })
    }

    const allowedActions: PreviewPedidoResult['allowedActions'] = []
    if (canCreate) {
      if (esEdicion) {
        allowedActions.push('actualizar')
      } else {
        allowedActions.push('crear')
        if (estadoEntregaProyectado === 'PENDIENTE') allowedActions.push('crear-y-enviar-a-ruta')
      }
    }

    // hoy no se restringe para ADMIN/ASISTENTE — la política de umbral es
    // PENDIENTE DE NEGOCIO (§8.2 del blueprint).
    const canSetManualPrice = true

    // ── Risk signals (detector detectivo — señal ≠ bloqueo).
    // CONSUMIDOR_FINAL = ausencia de cliente real: sin historial ni riesgo. ──
    let riskSignals: PreviewPedidoResult['riskSignals'] = []
    if (!esAnonimo) {
      const [pedidosRecientesRaw, precioMinimos] = await Promise.all([
        esClienteNuevo
          ? Promise.resolve([])
          : this.deps.pedidoRepo.findMany(
              { clienteId, estadoEntrega: ESTADOS_ENTREGA_VALIDOS },
              { take: 6, orderBy: 'desc' },
            ),
        this.deps.getPrecioMinimos(),
      ])
      // en edición, el propio pedido no debe compararse contra sí mismo.
      const pedidosRecientes = (esEdicion
        ? pedidosRecientesRaw.filter(p => readEntityId(p) !== input.pedidoId)
        : pedidosRecientesRaw
      ).slice(0, 5)
      const historial = pedidosRecientes.map((p, idx) =>
        pedidoEntityToPedidoBase(p as never, readEntityId(p) ?? `__real_${idx}__`),
      )
      const draft = draftToPedidoBase({
        clienteId,
        canal,
        resolvedItems: resueltos,
        total,
        saldo: saldoProyectado,
        nowIso: new Date().toISOString(),
      })
      const alertas = calcularAlertasCliente(
        {
          id: cliente.id,
          nombre: cliente.nombre ?? '',
          telefono: cliente.telefono ?? '',
          verificado: cliente.verificado,
          bloqueado: cliente.bloqueado,
          creadoPorRol: cliente.creadoPorRol,
        },
        [...historial, draft],
        { precioMinimos },
      )
      riskSignals = alertas.map(a => ({ tipo: a.tipo, severidad: a.severidad, detalle: a.detalle }))
    }

    // #408: aviso (no bloqueo) de venta repetida. Solo al crear; editar un pedido no es "cargarlo otra vez".
    let ventaRepetida: PreviewPedidoResult['ventaRepetida']
    if (!esEdicion && clienteId && this.deps.buscarVentaRepetida) {
      try {
        const repetida = await this.deps.buscarVentaRepetida({
          clienteId,
          items: input.items.map(i => ({ producto: i.producto, cantidad: i.cantidad })),
          total,
          offlineId: input.borradorId,
        })
        if (repetida) {
          ventaRepetida = repetida
          warnings.push({
            code: 'VENTA_POSIBLE_DUPLICADA',
            message: `Parece una venta repetida: hace ${repetida.haceSegundos} segundos se registró la venta #${repetida.numero} con el mismo cliente, los mismos productos y el mismo total.`,
          })
        }
      } catch {
        // El aviso es una ayuda: si la consulta falla, la venta sigue su curso sin él.
      }
    }

    // #1243: a dónde irá el dinero si el cliente debe otros pedidos (solo al crear, con pago y cliente real).
    let repartoFiados: PreviewPedidoResult['repartoFiados']
    const montoRecibidoCentavos = (input.pagos ?? []).reduce((s, p) => s + Math.max(0, Math.round(p.monto * 100)), 0)
    if (!esEdicion && !esAnonimo && clienteId && clienteId !== CLIENTE_NUEVO_PREVIEW_ID && montoRecibidoCentavos > 0 && this.deps.leerFiadosReparto) {
      try {
        const fiados = await this.deps.leerFiadosReparto(clienteId, input.negocioId ?? null)
        if (fiados && fiados.deudas.length > 0) {
          const totalCentavos = Math.round(total * 100)
          // Igual que al guardar: el saldo a favor que el cliente ya tenía se aplica primero a la venta nueva.
          const creditoCentavos = Math.min(Math.round((await this.deps.clienteRepo.getSaldoFavor(clienteId)) * 100), totalCentavos)
          const cupoCentavos = totalCentavos - creditoCentavos
          const r = repartirCobroEntrega({ anteriores: fiados.deudas, posteriores: [] }, cupoCentavos / 100, montoRecibidoCentavos / 100)
          const fechas = new Map(fiados.deudas.map(d => [d.id, d.fecha]))
          const deudaAntesCentavos = fiados.deudas.reduce((s, d) => s + Math.round((d.exigible ?? d.saldo) * 100), 0)
          const aplicadoAnterioresCentavos = r.anteriores.reduce((s, a) => s + Math.round(a.montoAplicado * 100), 0)
          const saldoPedidoCentavos = cupoCentavos - Math.round(r.alPedido * 100)
          repartoFiados = {
            anteriores: r.anteriores.map(a => ({ pedidoId: a.pedidoId, numero: a.numero, fecha: fechas.get(a.pedidoId) ?? '',
              montoAplicado: a.montoAplicado, saldoRestante: a.saldoRestante })),
            alPedido: r.alPedido,
            saldoPedido: saldoPedidoCentavos / 100,
            sobrante: r.sobrante,
            deudaAntes: deudaAntesCentavos / 100,
            deudaDespues: (deudaAntesCentavos - aplicadoAnterioresCentavos + saldoPedidoCentavos) / 100,
            version: fiados.version,
            ...(fiados.grupoNombre ? { grupoNombre: fiados.grupoNombre } : {}),
          }
        }
      } catch {
        // Es una ayuda para la pantalla: si la lectura falla, la venta sigue y el servidor reparte igual al guardar.
      }
    }

    return {
      calculation: {
        items,
        subtotal,
        recargoDomicilio,
        total,
        totalPagado,
        saldoProyectado,
        saldoFavorProyectado,
        estadoEntregaProyectado,
        estadoPagoProyectado,
      },
      permissions: { canCreate, canSetManualPrice },
      allowedActions,
      warnings,
      ventaRepetida,
      ...(repartoFiados ? { repartoFiados } : {}),
      riskSignals,
      excepcionAplicada,
      excepcionNoAplica,
      credito,
      entrega,
      requiresAuthorization: errorRegalo?.code === 'REGALO_REQUIERE_ADMIN',
      auditPreview: {
        actor: input.actorId,
        accion: esEdicion ? 'ACTUALIZAR_PEDIDO' : 'CREAR_PEDIDO',
        recurso: esEdicion ? 'Pedido (edición)' : 'Pedido (nuevo)',
        valoresRelevantes: { total, clienteId, canal, origen, tienePrecioManual },
      },
    }
  }
}

/** El id de la entidad Pedido es un VO PedidoId (`.get()`). Defensa por si el
 *  repo devuelve otra forma — el detector solo necesita un id único y estable. */
function readEntityId(p: unknown): string | undefined {
  const id = (p as { id?: unknown }).id
  if (typeof id === 'string') return id
  if (id && typeof (id as { get?: unknown }).get === 'function') return (id as { get(): string }).get()
  return undefined
}
